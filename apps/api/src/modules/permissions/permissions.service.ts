import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, withAudit, withSystem } from '@shikhi/db';
import { ALL_PERMISSIONS, normalizePermissions, type PermissionKey, type TemplateRole } from '@shikhi/shared';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';

type Tx = Prisma.TransactionClient;
export interface Access {
  role: 'STUDENT' | 'TEACHER' | 'PLATFORM_ADMIN';
  isSuperAdmin: boolean;
  keys: Set<string>;
}

const keysOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
/** Which template a person follows; null = no menu permissions (students, super admins). */
export const templateRoleOf = (u: { role: string; isSuperAdmin: boolean }): TemplateRole | null =>
  u.isSuperAdmin ? null : u.role === 'PLATFORM_ADMIN' ? 'ADMIN' : u.role === 'TEACHER' ? 'TEACHER' : null;

/** The only studio routes the admin console uses; every other studio route is closed to Admins (D-056). */
const ADMIN_STUDIO_KEYS: Partial<Record<PermissionKey, PermissionKey>> = {
  'studio.courses.unpublish': 'admin.courses.unpublish',
  'studio.pricing.setPrice': 'admin.courses.setPrice',
  'studio.history.view': 'admin.courses.view',
};

/** What each template starts with: everything, except that pricing and coupons are given to teachers one by one (D-057). */
const STARTING_KEYS: Record<TemplateRole, PermissionKey[]> = {
  ADMIN: ALL_PERMISSIONS.admin,
  TEACHER: ALL_PERMISSIONS.studio.filter((k) => !k.startsWith('studio.pricing.')),
};

/** Menu permissions (W3-32…35): who may use which menu and action; templates per role. */
@Injectable()
export class PermissionsService implements OnApplicationBootstrap {
  private readonly log = new Logger(PermissionsService.name);
  constructor(private readonly prisma: PrismaService) {}

  /**
   * First start after the feature ships: each template gets its STARTING_KEYS and each existing admin
   * and teacher gets a copy. Later starts only fill people still without
   * a copy. Idempotent; safe when API and worker start together.
   */
  async onApplicationBootstrap() {
    await withSystem(this.prisma.db, 'permissions-bootstrap', async (tx) => {
      await tx.roleTemplate.createMany({
        data: (['ADMIN', 'TEACHER'] as const).map((role) => ({ role, keys: STARTING_KEYS[role] })),
        skipDuplicates: true,
      });
      for (const role of ['ADMIN', 'TEACHER'] as const) {
        const t = await this.template(role, tx);
        const n = await tx.user.updateMany({
          where: { role: role === 'ADMIN' ? 'PLATFORM_ADMIN' : 'TEACHER', isSuperAdmin: false, permissions: { equals: Prisma.DbNull } },
          data: { permissions: t.keys, permissionsFrom: t.version, permissionsChangedAt: new Date() },
        });
        if (n.count) this.log.log(`${n.count} ${role.toLowerCase()}(s) got template v${t.version}`);
      }
    });
  }

  // ---- checks (PermissionGuard) ----
  async access(userId: string): Promise<Access> {
    const u = await this.prisma.db.user.findUnique({ where: { id: userId }, select: { role: true, isSuperAdmin: true, permissions: true } });
    if (!u) throw new AppError('UNAUTHORIZED');
    return { role: u.role, isSuperAdmin: u.isSuperAdmin, keys: new Set(keysOf(u.permissions)) };
  }

  /** The Super Admin may do everything. Course content belongs to its teachers: Admins get no studio permission (D-056). */
  allows(who: Access, key: PermissionKey): boolean {
    if (who.isSuperAdmin) return true;
    if (who.role === 'PLATFORM_ADMIN' && key.startsWith('studio.')) {
      const adminKey = ADMIN_STUDIO_KEYS[key];
      return !!adminKey && who.keys.has(adminKey);
    }
    return who.keys.has(key);
  }

  /** Everything the web needs to draw menus: all keys for the super admin. */
  keysFor(u: { role: string; isSuperAdmin: boolean; permissions: unknown }): PermissionKey[] {
    if (u.isSuperAdmin) return [...ALL_PERMISSIONS.admin, ...ALL_PERMISSIONS.studio];
    const role = templateRoleOf(u);
    return role ? normalizePermissions(role, keysOf(u.permissions)) : [];
  }

  // ---- templates (W3-34) ----
  async template(role: TemplateRole, tx: Tx = this.prisma.db) {
    const t = await tx.roleTemplate.findUnique({ where: { role } });
    if (!t) throw new AppError('NOT_FOUND');
    const names = await this.names([t.updatedById]);
    return { role, version: t.version, keys: normalizePermissions(role, keysOf(t.keys)), updatedAt: t.updatedAt, updatedBy: t.updatedById ? { fullName: names.get(t.updatedById) ?? '—' } : null };
  }

  /** The copy a new account starts with (W3-04 teachers, W3-35 admins). Call inside the create transaction. */
  async initial(tx: Tx, role: TemplateRole) {
    const t = await this.template(role, tx);
    return { permissions: t.keys, permissionsFrom: t.version, permissionsChangedAt: new Date() };
  }

  async templates() {
    const [admin, teacher] = await Promise.all([this.template('ADMIN'), this.template('TEACHER')]);
    const behind = await Promise.all(
      [admin, teacher].map(async (t) => {
        const where = this.peopleWhere(t.role);
        const [total, older] = await Promise.all([this.prisma.db.user.count({ where }), this.prisma.db.user.count({ where: { ...where, OR: [{ permissionsFrom: null }, { permissionsFrom: { lt: t.version } }] } })]);
        return { total, older };
      }),
    );
    return [
      { ...admin, people: behind[0] },
      { ...teacher, people: behind[1] },
    ];
  }

  /** New version; existing people keep theirs until the template is copied to them. */
  async setTemplate(ctx: RequestCtx, role: TemplateRole, keys: string[], reason: string) {
    const clean = normalizePermissions(role, keys);
    await withAudit(this.prisma.db, ctx, (tx) => tx.roleTemplate.update({ where: { role }, data: { keys: clean, version: { increment: 1 }, updatedById: ctx.userId } }), { action: 'ROLE_TEMPLATE_SAVED', reason });
    return this.template(role);
  }

  async copyTemplate(ctx: RequestCtx, role: TemplateRole, userIds: string[], reason?: string) {
    const t = await this.template(role);
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const n = await tx.user.updateMany({ where: { ...this.peopleWhere(role), id: { in: userIds } }, data: { permissions: t.keys, permissionsFrom: t.version, permissionsChangedAt: new Date() } });
        if (n.count !== new Set(userIds).size) throw new AppError('NOT_FOUND'); // someone not on this role
      },
      { action: 'ROLE_TEMPLATE_COPIED', reason },
    );
    return { copied: userIds.length, version: t.version };
  }

  // ---- people (W3-32, W3-33) ----
  async people(role: TemplateRole) {
    const rows = await this.prisma.db.user.findMany({ where: this.peopleWhere(role), orderBy: { fullName: 'asc' }, select: this.personSelect });
    return rows.map((u) => this.personView(u));
  }

  async person(id: string) {
    const u = await this.prisma.db.user.findUnique({ where: { id }, select: this.personSelect });
    if (!u || !templateRoleOf(u)) throw new AppError('NOT_FOUND');
    return this.personView(u);
  }

  async setPerson(ctx: RequestCtx, id: string, keys: string[], reason: string) {
    const u = await this.prisma.db.user.findUnique({ where: { id }, select: { role: true, isSuperAdmin: true } });
    const role = u && templateRoleOf(u);
    if (!role) throw new AppError('NOT_FOUND'); // students and the super admin have no menu permissions
    await withAudit(this.prisma.db, ctx, (tx) => tx.user.update({ where: { id }, data: { permissions: normalizePermissions(role, keys), permissionsChangedAt: new Date() } }), { action: 'USER_PERMISSIONS_SAVED', reason });
    return this.person(id);
  }

  private peopleWhere(role: TemplateRole): Prisma.UserWhereInput {
    return role === 'ADMIN' ? { role: 'PLATFORM_ADMIN', isSuperAdmin: false } : { role: 'TEACHER' };
  }
  private readonly personSelect = { id: true, fullName: true, email: true, role: true, isSuperAdmin: true, status: true, lastLoginAt: true, permissions: true, permissionsFrom: true, permissionsChangedAt: true } as const;
  private personView(u: PersonRow) {
    const role = templateRoleOf(u)!;
    return { id: u.id, fullName: u.fullName, email: u.email, role, status: u.status, lastLoginAt: u.lastLoginAt, permissions: this.keysFor(u), permissionsFrom: u.permissionsFrom, permissionsChangedAt: u.permissionsChangedAt };
  }

  private async names(ids: (string | null)[]) {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map<string, string>();
    const users = await this.prisma.db.user.findMany({ where: { id: { in: want } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }
}

type PersonRow = Prisma.UserGetPayload<{ select: { id: true; fullName: true; email: true; role: true; isSuperAdmin: true; status: true; lastLoginAt: true; permissions: true; permissionsFrom: true; permissionsChangedAt: true } }>;
