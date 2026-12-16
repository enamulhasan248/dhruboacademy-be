import pino from 'pino';
import { Writable } from 'node:stream';
import { loadSecrets } from '../config/secrets';
import { REDACT } from './observability';

it('log lines never carry passwords, tokens or cookies', () => {
  let line = '';
  const sink = new Writable({ write: (c, _e, cb) => ((line += c.toString()), cb()) });
  const log = pino({ redact: { paths: REDACT, censor: '[REDACTED]' } }, sink);
  log.info({
    req: { headers: { authorization: 'Bearer eyJsecret', cookie: 'shikhi_rt=abc' } },
    res: { headers: { 'set-cookie': 'shikhi_rt=abc' } },
    body: { password: 'hunter22hunter', token: 'tok', tempPassword: 'tmp' },
  });
  for (const secret of ['eyJsecret', 'shikhi_rt=abc', 'hunter22hunter', '"tok"', '"tmp"']) expect(line).not.toContain(secret);
  expect(line).toContain('[REDACTED]');
});

it('loads SSM parameters by path without overriding explicit env', async () => {
  const pages = [
    { Parameters: [{ Name: '/edtech/prod/DATABASE_URL', Value: 'mysql://x' }, { Name: '/edtech/prod/PORT', Value: '9999' }], NextToken: 'n' },
    { Parameters: [{ Name: '/edtech/prod/JWT_ACCESS_SECRET', Value: 's'.repeat(40) }] },
  ];
  const client = { send: jest.fn(async () => pages.shift()) };
  const env: NodeJS.ProcessEnv = { SSM_PATH: '/edtech/prod/', PORT: '4000' };
  expect(await loadSecrets(env, client as never)).toEqual(['DATABASE_URL', 'JWT_ACCESS_SECRET']);
  expect(env).toMatchObject({ DATABASE_URL: 'mysql://x', PORT: '4000' });
  expect(await loadSecrets({}, client as never)).toEqual([]); // no SSM_PATH: nothing to do
});
