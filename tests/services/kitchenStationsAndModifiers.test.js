// Prep stations (kitchenTicket.service) and item add-ons (modifiers.service): the
// edge cases the table flow test does not cover.
const mockSettings = {};
jest.mock('../../electron/repositories/settings.repository', () => ({ get: (key) => mockSettings[key] ?? null, set: (key, value) => { mockSettings[key] = value; } }));
jest.mock('../../electron/repositories/kitchen.repository', () => ({ getSaleTicket: jest.fn() }));
jest.mock('../../electron/repositories/tables.repository', () => ({ getRoundTicket: jest.fn() }));
jest.mock('../../electron/services/auth.service', () => ({ requireAuth: jest.fn() }));
jest.mock('../../electron/services/logger.service', () => ({ logError: jest.fn() }));
jest.mock('../../electron/services/print.service', () => ({
  isValidPrinterName: jest.fn((name) => name !== 'BAD'),
  buildKitchenTicketHtml: jest.fn((ticket, opts) => `${opts.stationName || 'main'}:${ticket.items.map((i) => i.product_name).join(',')}`),
  printHtml: jest.fn().mockResolvedValue(true),
  cutPaper: jest.fn().mockResolvedValue(true),
}));

const kitchenTicket = require('../../electron/services/kitchenTicket.service');
const modifiers = require('../../electron/services/modifiers.service');
const print = require('../../electron/services/print.service');
const kitchenRepo = require('../../electron/repositories/kitchen.repository');
const tablesRepo = require('../../electron/repositories/tables.repository');

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
});

describe('prep stations', () => {
  test('a bad or non-list setting gives no stations, and nameless or oversized entries are cleaned', () => {
    expect(kitchenTicket.getStations('not json')).toEqual([]);
    expect(kitchenTicket.getStations('{"a":1}')).toEqual([]);
    expect(kitchenTicket.getStations(null)).toEqual([]);
    const cleaned = kitchenTicket.getStations(JSON.stringify([
      { name: ' بار ', printer: ' BAR ', categoryIds: ['3', 0, -2, 'x', 4.5, 5] },
      { name: '   ', printer: 'X' },
      { name: 'شواية' },
    ]));
    expect(cleaned).toEqual([
      { name: 'بار', printer: 'BAR', categoryIds: [3, 5] },
      { name: 'شواية', printer: '', categoryIds: [] },
    ]);
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `م${i}` }));
    expect(kitchenTicket.getStations(JSON.stringify(many))).toHaveLength(20);
  });

  test('items go to their own station, an uncategorised item to the main kitchen, and groups keep station order', () => {
    const stations = kitchenTicket.getStations(JSON.stringify([
      { name: 'بار', printer: 'BAR', categoryIds: [1] },
      { name: 'شواية', printer: 'GRILL', categoryIds: [2] },
    ]));
    const items = [
      { category_id: 2, product_name: 'كباب' }, { category_id: null, product_name: 'سلطة' },
      { category_id: 1, product_name: 'عصير' }, { category_id: 2, product_name: 'كفتة' },
    ];
    const groups = kitchenTicket.splitByStation(items, stations, 'KITCHEN');
    expect(groups.map((g) => [g.stationName, g.items.map((i) => i.product_name)])).toEqual([
      [null, ['سلطة']], ['بار', ['عصير']], ['شواية', ['كباب', 'كفتة']],
    ]);
  });

  test('with no stations everything is one main-kitchen ticket, and no items means no tickets', () => {
    const groups = kitchenTicket.splitByStation([{ category_id: 1, product_name: 'أ' }, { category_id: 2, product_name: 'ب' }], [], 'K');
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ stationName: null, printer: 'K' });
    expect(kitchenTicket.splitByStation([], [{ name: 'بار', printer: 'B', categoryIds: [1] }], 'K')).toEqual([]);
  });

  test('printing sends each station its own part, a failing printer does not stop the others', async () => {
    mockSettings.prep_stations = JSON.stringify([
      { name: 'بار', printer: 'BAD', categoryIds: [1] },
      { name: 'شواية', printer: 'GRILL', categoryIds: [2] },
    ]);
    mockSettings.kitchen_printer_name = 'KITCHEN';
    tablesRepo.getRoundTicket.mockReturnValue({ items: [
      { category_id: 1, product_name: 'عصير' }, { category_id: 2, product_name: 'كباب' }, { category_id: 9, product_name: 'سلطة' },
    ] });
    const result = await kitchenTicket.printKitchenTicket({ roundId: 4 });
    expect(result.printed).toEqual(['المطبخ', 'شواية']);
    expect(result.failed).toEqual([{ station: 'بار', error: 'اسم الطابعة غير صالح' }]);
    expect(print.printHtml).toHaveBeenCalledTimes(2);
    expect(print.printHtml).toHaveBeenCalledWith('main:سلطة', { printerName: 'KITCHEN' });
    expect(print.printHtml).toHaveBeenCalledWith('شواية:كباب', { printerName: 'GRILL' });
  });

  test('a sale ticket is read by sale id, a round by round id, and a missing or bad id is refused', async () => {
    mockSettings.kitchen_printer_name = 'KITCHEN';
    kitchenRepo.getSaleTicket.mockReturnValue({ items: [{ category_id: 1, product_name: 'أ' }] });
    await kitchenTicket.printKitchenTicket({ saleId: 7 });
    expect(kitchenRepo.getSaleTicket).toHaveBeenCalledWith(7);
    expect(tablesRepo.getRoundTicket).not.toHaveBeenCalled();
    await expect(kitchenTicket.printKitchenTicket({ saleId: 0 })).rejects.toThrow('رقم الطلب غير صالح');
    kitchenRepo.getSaleTicket.mockReturnValue(null);
    await expect(kitchenTicket.printKitchenTicket({ saleId: 8 })).rejects.toThrow('طلب المطبخ غير موجود');
  });

  test('with no kitchen printer and no station printers nothing is printed and nothing fails', async () => {
    kitchenRepo.getSaleTicket.mockReturnValue({ items: [{ category_id: 1, product_name: 'أ' }] });
    expect(await kitchenTicket.printKitchenTicket({ saleId: 1 })).toEqual({ printed: [], failed: [] });
    expect(print.printHtml).not.toHaveBeenCalled();
  });
});

describe('item add-ons', () => {
  const catalog = [{ name: 'جبنة', price: 10 }, { name: 'بيض', price: 7.5 }, { name: 'من غير بصل', price: 0 }];

  test('the catalog drops entries with no name, a negative or non-numeric price, and bad JSON gives an empty list', () => {
    mockSettings.sector_addons = JSON.stringify([
      { name: 'جبنة', price: '10' }, { name: '', price: 5 }, { name: 'سالب', price: -1 }, { name: 'نص', price: 'x' }, null,
    ]);
    expect(modifiers.getCatalog()).toEqual([{ name: 'جبنة', price: 10 }]);
    mockSettings.sector_addons = '{broken';
    expect(modifiers.getCatalog()).toEqual([]);
    mockSettings.sector_addons = '{"a":1}';
    expect(modifiers.getCatalog()).toEqual([]);
  });

  test('prices come from the catalog, repeated names count once, and the sum is rounded to cents', () => {
    expect(modifiers.resolveModifiers(['جبنة', 'بيض', 'جبنة'], catalog)).toEqual({
      modifiers: [catalog[0], catalog[1]], extra: 17.5,
    });
    expect(modifiers.resolveModifiers([' جبنة '], catalog).extra).toBe(10);
    expect(modifiers.resolveModifiers([{ name: 'x' }].map(() => 'من غير بصل'), catalog).extra).toBe(0);
    expect(modifiers.resolveModifiers([], catalog)).toEqual({ modifiers: [], extra: 0 });
    expect(modifiers.resolveModifiers(undefined, catalog)).toEqual({ modifiers: [], extra: 0 });
    const cents = [{ name: 'أ', price: 0.1 }, { name: 'ب', price: 0.2 }];
    expect(modifiers.resolveModifiers(['أ', 'ب'], cents).extra).toBe(0.3);
  });

  test('an unknown add-on, a non-list, or more than ten add-ons are refused', () => {
    expect(() => modifiers.resolveModifiers(['مش موجودة'], catalog)).toThrow('مش موجودة في قائمة الإضافات');
    expect(() => modifiers.resolveModifiers('جبنة', catalog)).toThrow('الإضافات غير صالحة');
    const eleven = Array.from({ length: 11 }, (_, i) => `إضافة${i}`);
    expect(() => modifiers.resolveModifiers(eleven, eleven.map((name) => ({ name, price: 1 })))).toThrow('الإضافات غير صالحة');
    expect(() => modifiers.resolveModifiers([null], catalog)).toThrow('مش موجودة');
  });

  test('a kitchen note is cleaned, blank becomes null, and long or non-text notes are refused', () => {
    expect(modifiers.cleanNote(undefined)).toBeNull();
    expect(modifiers.cleanNote(null)).toBeNull();
    expect(modifiers.cleanNote('   ')).toBeNull();
    expect(modifiers.cleanNote('  من غير \n  بصل ')).toBe('من غير بصل');
    expect(modifiers.cleanNote('ا'.repeat(modifiers.MAX_NOTE_LENGTH))).toHaveLength(modifiers.MAX_NOTE_LENGTH);
    expect(() => modifiers.cleanNote('ا'.repeat(modifiers.MAX_NOTE_LENGTH + 1))).toThrow('أطول من');
    expect(() => modifiers.cleanNote(5)).toThrow('ملاحظة الصنف غير صالحة');
  });

  test('add-ons are stored on the line as a copy, and no add-ons store null', () => {
    const stored = modifiers.serializeModifiers([catalog[0]]);
    expect(JSON.parse(stored)).toEqual([{ name: 'جبنة', price: 10 }]);
    expect(modifiers.serializeModifiers([])).toBeNull();
    expect(modifiers.serializeModifiers(undefined)).toBeNull();
    expect(modifiers.parseModifiers(stored)).toEqual([{ name: 'جبنة', price: 10 }]);
    expect(modifiers.parseModifiers('oops')).toEqual([]);
  });
});
