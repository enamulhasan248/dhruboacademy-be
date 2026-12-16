import { GetParametersByPathCommand, SSMClient, type Parameter } from '@aws-sdk/client-ssm';

/**
 * Production secrets come from AWS SSM Parameter Store at container start (Arch §6, §10): with SSM_PATH=/edtech/prod/
 * every SecureString under it (e.g. /edtech/prod/DATABASE_URL) becomes an env var unless one is already set.
 * Values are never logged. Credentials come from the EC2 instance role.
 */
export async function loadSecrets(env: NodeJS.ProcessEnv = process.env, client?: Pick<SSMClient, 'send'>): Promise<string[]> {
  const path = env.SSM_PATH;
  if (!path) return [];
  const ssm = client ?? new SSMClient({ region: env.AWS_REGION ?? env.S3_REGION ?? 'ap-south-1' });
  const loaded: string[] = [];
  let next: string | undefined;
  do {
    const r = (await ssm.send(new GetParametersByPathCommand({ Path: path, Recursive: true, WithDecryption: true, NextToken: next }))) as { Parameters?: Parameter[]; NextToken?: string };
    for (const p of r.Parameters ?? []) {
      const name = p.Name?.split('/').pop();
      if (!name || p.Value === undefined || env[name] !== undefined) continue;
      env[name] = p.Value;
      loaded.push(name); // names only
    }
    next = r.NextToken;
  } while (next);
  return loaded;
}
