const express = require('express');
const router = express.Router();
const purchasesService = require('../electron/services/purchases.service');
const {
  validateExpress,
  purchaseCreateBodySchema,
  purchasePaymentBodySchema,
  purchaseListQuerySchema,
} = require('../electron/validators/zod');

router.get('/purchases', validateExpress({ query: purchaseListQuerySchema }), (req, res, next) => {
  try {
    res.json(purchasesService.getAllPurchases(req.query));
  } catch (err) {
    next(err);
  }
});

router.post('/purchases', validateExpress({ body: purchaseCreateBodySchema }), (req, res, next) => {
  try {
    const result = purchasesService.createPurchase(req.body);
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

router.post('/purchases/payment', validateExpress({ body: purchasePaymentBodySchema }), (req, res, next) => {
  try {
    const result = purchasesService.recordSupplierPayment(req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
