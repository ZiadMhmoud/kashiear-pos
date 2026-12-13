const express = require('express');
const router = express.Router();
const salesService = require('../electron/services/sales.service');
const {
  validateExpress,
  saleCreateBodySchema,
  idParamSchema,
} = require('../electron/validators/zod');

router.post('/sales', validateExpress({ body: saleCreateBodySchema }), (req, res, next) => {
  try {
    const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'] || req.body?.idempotencyKey;
    const result = salesService.createSale({ ...req.body, idempotencyKey });
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    if (err.statusCode === 409 || err.code === 'IDEMPOTENCY_IN_FLIGHT' || err.code === 'IDEMPOTENCY_CONCURRENT_RACE') {
      return res.status(409).json({ error: err.message, code: err.code || 'IDEMPOTENCY_IN_FLIGHT' });
    }
    if (err.statusCode === 422 || err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH') {
      return res.status(422).json({ error: err.message, code: err.code });
    }
    next(err);
  }
});

router.get('/sales/:id', validateExpress({ params: idParamSchema }), (req, res, next) => {
  try {
    const sale = salesService.getSaleById(req.params.id);
    if (!sale) {
      return res.status(404).json({ error: 'Sale not found' });
    }
    res.json(sale);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
