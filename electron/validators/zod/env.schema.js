const { z, parseWithZod } = require('./middleware');

const optionalPort = (label) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.coerce.number({ error: label }).int(label).min(1, label).max(65535, label).optional()
  );

const optionalPositiveInt = (label) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.coerce.number({ error: label }).int(label).positive(label).optional()
  );

const centralEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
  PORT: optionalPort('PORT غير صالح'),
  HTTPS_PORT: optionalPort('HTTPS_PORT غير صالح'),
  LB_PORT: optionalPort('LB_PORT غير صالح'),
  LB_BIND_HOST: z.string().trim().optional(),
  LB_SSL_CERT: z.string().trim().optional(),
  LB_SSL_KEY: z.string().trim().optional(),
  CENTRAL_BIND_HOST: z.string().trim().optional(),
  CENTRAL_SSL_CERT: z.string().trim().optional(),
  CENTRAL_SSL_KEY: z.string().trim().optional(),
  CENTRAL_REQUIRE_HTTPS: z.enum(['true', 'false']).optional(),
  PGPORT: optionalPort('PGPORT غير صالح'),
  PGSSLMODE: z.enum(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']).optional(),
  PGSSLROOTCERT: z.string().trim().optional(),
  PG_STATEMENT_TIMEOUT_MS: optionalPositiveInt('PG_STATEMENT_TIMEOUT_MS غير صالح'),
  PG_ALLOW_SUPERUSER: z.enum(['true', 'false']).optional(),
  PG_ALLOW_INSECURE_REMOTE: z.enum(['true', 'false']).optional(),
  REDIS_URL: z.string().trim().url('REDIS_URL غير صالح').optional().or(z.literal('')),
  BULLMQ_ENABLED: z.enum(['true', 'false']).optional(),
  SYNC_WORKER_CONCURRENCY: optionalPositiveInt('SYNC_WORKER_CONCURRENCY غير صالح'),
  WEBHOOK_WORKER_CONCURRENCY: optionalPositiveInt('WEBHOOK_WORKER_CONCURRENCY غير صالح'),
  SYNC_RATE_LIMIT_MAX: optionalPositiveInt('SYNC_RATE_LIMIT_MAX غير صالح'),
  WEBHOOK_RATE_LIMIT_MAX: optionalPositiveInt('WEBHOOK_RATE_LIMIT_MAX غير صالح'),
}).passthrough();

function validateCentralEnv(env = process.env) {
  return parseWithZod(centralEnvSchema, env, 'إعدادات متغيرات البيئة غير صالحة');
}

module.exports = {
  centralEnvSchema,
  validateCentralEnv,
};
