// Shared Zod validation helpers for Express routes (routes/*.js) and central-server.js.
const { z } = require('zod');

function formatZodIssues(zodError) {
  return (zodError?.issues || []).map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

function createValidationError(zodError, fallbackMessage = 'بيانات الطلب غير صالحة') {
  const issues = formatZodIssues(zodError);
  const message = issues[0]?.message || fallbackMessage;
  const err = new Error(message);
  err.statusCode = 400;
  err.code = 'VALIDATION_ERROR';
  err.issues = issues;
  return err;
}

/**
 * Parse `data` with a Zod schema or throw a 400 Validation Error with the first issue message.
 */
function parseWithZod(schema, data, fallbackMessage = 'بيانات الطلب غير صالحة') {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw createValidationError(result.error, fallbackMessage);
  }
  return result.data;
}

/**
 * Express middleware factory validating `req.body`, `req.query`, and/or `req.params` with Zod.
 */
function validateExpress({ body, query, params } = {}) {
  return (req, res, next) => {
    try {
      if (params) req.params = parseWithZod(params, req.params || {});
      if (query) req.query = parseWithZod(query, req.query || {});
      if (body) req.body = parseWithZod(body, req.body ?? {});
      return next();
    } catch (err) {
      if (err.code === 'VALIDATION_ERROR') {
        return res.status(400).json({
          error: err.message,
          code: err.code,
          details: err.issues,
        });
      }
      return next(err);
    }
  };
}

const positiveIntId = (label = 'المعرف غير صالح') =>
  z.coerce.number({ error: label }).int(label).positive(label);

const isoDateString = (label = 'صيغة التاريخ يجب أن تكون YYYY-MM-DD') =>
  z.string({ error: label }).regex(/^\d{4}-\d{2}-\d{2}$/, label);

/** Returns a Zod transform callback that omits server-derived keys sent by clients. */
const stripFields = (...keys) => (obj) => {
  const copy = { ...obj };
  for (const key of keys) delete copy[key];
  return copy;
};

module.exports = {
  z,
  formatZodIssues,
  createValidationError,
  parseWithZod,
  validateExpress,
  positiveIntId,
  isoDateString,
  stripFields,
};
