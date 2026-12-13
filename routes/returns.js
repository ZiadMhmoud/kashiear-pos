const express = require('express');
const router = express.Router();
const returnsService = require('../electron/services/returns.service');
const {
  validateExpress,
  saleIdParamSchema,
  returnProcessBodySchema,
} = require('../electron/validators/zod');

router.get('/returns/find-sale/:saleId', validateExpress({ params: saleIdParamSchema }), (req, res, next) => {
  try {
    const data = returnsService.findSale(req.params.saleId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.post('/returns/process', validateExpress({ body: returnProcessBodySchema }), (req, res, next) => {
  try {
    const result = returnsService.processReturn(req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

router.get('/returns/recent', (req, res, next) => {
  try {
    res.json(returnsService.getRecentReturns());
  } catch (err) {
    next(err);
  }
});

module.exports = router;
