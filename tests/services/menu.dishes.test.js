/**
 * A restaurant's menu: a dish is a product with kind='menu', an ingredient is kind='stock'.
 * A dish is created without stock or cost, can be sold without stock of its own,
 * takes a recipe of ingredients only, and can be moved back to the ingredients.
 */
const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const mockDb = new Database(':memory:');
mockDb.pragma('foreign_keys = ON');

jest.mock('../../electron/database/db', () => ({ db: mockDb, dbPath: ':memory:' }));

const bcrypt = require('bcryptjs');
const authService = require('../../electron/services/auth.service');
const productsService = require('../../electron/services/products.service');
const recipesService = require('../../electron/services/recipes.service');
const usersRepo = require('../../electron/repositories/users.repository');
const variantsRepo = require('../../electron/repositories/productVariants.repository');
const inventoryRepo = require('../../electron/repositories/inventory.repository');

const productRow = (id) => mockDb.prepare('SELECT kind, is_service FROM products WHERE id = ?').get(id);
const find = (id) => productsService.getAllProductsWithVariants().find((p) => p.id === id);

let beef;
let dish;

beforeAll(() => {
  mockDb.exec(fs.readFileSync(path.join(__dirname, '../../electron/database/schema.sql'), 'utf-8'));
  inventoryRepo.createBranch({ name: 'الفرع الرئيسي' });
  usersRepo.create({ username: 'owner', passwordHash: bcrypt.hashSync('owner-pass', 4), role: 'admin', forcePasswordChange: false });
  authService.login('owner', 'owner-pass');
  beef = productsService.addProductWithVariant({ name: 'لحمة', sellingPrice: 300, purchasePrice: 150, stockQuantity: 10 });
  // The client sends stock and cost for a dish too; the server ignores them.
  dish = productsService.addProductWithVariant({ name: 'برجر', sellingPrice: 120, purchasePrice: 99, stockQuantity: 7, kind: 'menu' });
});

afterAll(() => { if (mockDb.open) mockDb.close(); });

test('an ingredient is stock by default and a dish is a menu item sold without stock of its own', () => {
  expect(productRow(beef.productId)).toEqual({ kind: 'stock', is_service: 0 });
  expect(productRow(dish.productId)).toEqual({ kind: 'menu', is_service: 1 });
  expect(find(dish.productId).kind).toBe('menu');
  expect(variantsRepo.getById(dish.variantId)).toMatchObject({ stock_quantity: 0, purchase_price: 0, selling_price: 120 });
});

test('a recipe belongs to a dish and uses ingredients only', () => {
  expect(() => recipesService.setRecipe(beef.variantId, [{ variantId: dish.variantId, quantity: 1 }]))
    .toThrow('من المنيو');
  const other = productsService.addProductWithVariant({ name: 'عيش', sellingPrice: 5, stockQuantity: 5 });
  expect(() => recipesService.setRecipe(other.variantId, [{ variantId: beef.variantId, quantity: 1 }]))
    .toThrow('طبق من المنيو');
  recipesService.setRecipe(dish.variantId, [{ variantId: beef.variantId, quantity: 0.15 }]);
  expect(find(dish.productId).variants[0].has_recipe).toBe(1);
});

test('a dish with a recipe cannot move to the ingredients, and a used ingredient cannot move to the menu', () => {
  expect(() => productsService.updateProduct(dish.productId, { name: 'برجر', kind: 'stock' })).toThrow('ليه وصفة');
  expect(() => productsService.updateProduct(beef.productId, { name: 'لحمة', kind: 'menu' })).toThrow('مكون في وصفة');

  recipesService.setRecipe(dish.variantId, []);
  productsService.updateProduct(dish.productId, { name: 'برجر', kind: 'stock' });
  expect(productRow(dish.productId)).toEqual({ kind: 'stock', is_service: 0 });
  productsService.updateProduct(dish.productId, { name: 'برجر', kind: 'menu' });
  expect(productRow(dish.productId)).toEqual({ kind: 'menu', is_service: 1 });
});

test('an ingredient keeps its unit: set on add, changed on edit, kept when an edit omits it', () => {
  const oil = productsService.addProductWithVariant({ name: 'زيت', sellingPrice: 60, stockQuantity: 2, unit: 'لتر' });
  expect(find(oil.productId).unit).toBe('لتر');
  productsService.updateProduct(oil.productId, { name: 'زيت', unit: 'علبة' });
  expect(find(oil.productId).unit).toBe('علبة');
  productsService.updateProduct(oil.productId, { name: 'زيت ذرة' });
  expect(find(oil.productId).unit).toBe('علبة');
});
