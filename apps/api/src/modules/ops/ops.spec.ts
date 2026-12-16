import { dumpArgs } from './ops.service';

it('mysqldump: consistent dump, password only in the environment', () => {
  const { args, password } = dumpArgs('mysql://backup%40x:s3cr%3Ft@db.internal:3306/edtech');
  expect(password).toBe('s3cr?t');
  expect(args.join(' ')).not.toContain('s3cr');
  expect(args).toEqual(expect.arrayContaining(['--single-transaction', '--routines', '--triggers', '-h', 'db.internal', '-P', '3306', '-u', 'backup@x', 'edtech']));
});
