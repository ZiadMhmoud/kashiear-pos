const { dialog } = require('electron');
const path = require('node:path');
const { writeXlsxFile, writeCsvFile } = require('./excel.util');

async function exportToExcel(data, sheetName, defaultFileName) {
  if (!data || data.length === 0) {
    throw new Error('لا توجد بيانات للتصدير');
  }

  const result = dialog.showSaveDialogSync({
    title: 'تصدير إلى Excel',
    defaultPath: defaultFileName,
    filters: [{ name: 'Excel Files', extensions: ['xlsx'] }],
  });

  if (!result) {
    return { canceled: true };
  }

  await writeXlsxFile(result, sheetName, data);
  return { canceled: false, path: result };
}

async function exportToExcelOrCsv(data, sheetName, defaultFileName) {
  if (!data || data.length === 0) {
    throw new Error('لا توجد بيانات للتصدير');
  }

  const result = dialog.showSaveDialogSync({
    title: 'تصدير بيانات الموظفين',
    defaultPath: defaultFileName,
    filters: [
      { name: 'Excel Workbook', extensions: ['xlsx'] },
      { name: 'CSV UTF-8', extensions: ['csv'] },
    ],
  });
  if (!result) return { canceled: true };

  if (path.extname(result).toLowerCase() === '.csv') {
    writeCsvFile(result, data);
  } else {
    await writeXlsxFile(result, sheetName, data);
  }
  return { canceled: false, path: result };
}

// Internal tables and columns that are not the shop's business data.
const SKIPPED_TABLES = new Set(['settings', 'revoked_tokens']);
const SECRET_COLUMN = /hash|secret|token|password/i;
const TABLE_NAME_SAFE = (name) => `"${String(name).replace(/"/g, '""')}"`;

function listExportableTables(database) {
  const tables = database.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const virtualNames = tables
    .filter((t) => /^create virtual table/i.test(t.sql || ''))
    .map((t) => t.name);

  const exportable = [];
  for (const { name, sql } of tables) {
    const isVirtualOrShadow = !sql || virtualNames.some((v) => name === v || name.startsWith(`${v}_`));
    if (SKIPPED_TABLES.has(name) || isVirtualOrShadow) continue;

    // Array.from: exceljs checks `instanceof Array`, which fails for arrays made from native results under jest.
    const columns = Array.from(database.prepare(`PRAGMA table_info(${TABLE_NAME_SAFE(name)})`).all(), (c) => c.name)
      .filter((c) => !SECRET_COLUMN.test(c));
    if (columns.length === 0) continue;

    const countRow = database.prepare(`SELECT COUNT(*) AS cnt FROM ${TABLE_NAME_SAFE(name)}`).get();
    exportable.push({ name, columns, rowCount: Number(countRow?.cnt || 0) });
  }

  return exportable;
}

function readTableRows(database, tableName, columns) {
  const select = `SELECT ${columns.map((c) => TABLE_NAME_SAFE(c)).join(', ')} FROM ${TABLE_NAME_SAFE(tableName)}`;
  const rows = [];
  for (const row of database.prepare(select).iterate()) {
    const clean = {};
    for (const col of columns) {
      clean[col] = Buffer.isBuffer(row[col]) ? null : row[col];
    }
    rows.push(clean);
  }
  return rows;
}

function previewExportableTable(database, tableName, { search = '', page = 1, pageSize = 50 } = {}) {
  const tables = listExportableTables(database);
  const meta = tables.find((t) => t.name === tableName);
  if (!meta) {
    throw new Error('الجدول المطلوب غير متاح للعرض');
  }

  const safePageSize = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const colList = meta.columns.map((c) => TABLE_NAME_SAFE(c)).join(', ');
  const term = String(search || '').trim();
  let whereSql = '';
  let params = [];
  if (term) {
    const escaped = term.replace(/[\\%_]/g, '\\$&');
    const likeParam = `%${escaped}%`;
    whereSql = ` WHERE (${meta.columns.map((c) => `CAST(${TABLE_NAME_SAFE(c)} AS TEXT) LIKE ? ESCAPE '\\'`).join(' OR ')})`;
    params = meta.columns.map(() => likeParam);
  }

  const filteredCountRow = database
    .prepare(`SELECT COUNT(*) AS cnt FROM ${TABLE_NAME_SAFE(meta.name)}${whereSql}`)
    .get(...params);
  const filteredRows = Number(filteredCountRow?.cnt || 0);
  const totalPages = Math.max(1, Math.ceil(filteredRows / safePageSize));
  const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
  const offset = (safePage - 1) * safePageSize;

  const rawRows = database
    .prepare(`SELECT ${colList} FROM ${TABLE_NAME_SAFE(meta.name)}${whereSql} LIMIT ? OFFSET ?`)
    .all(...params, safePageSize, offset);

  const rows = rawRows.map((row) => {
    const clean = {};
    for (const col of meta.columns) {
      clean[col] = Buffer.isBuffer(row[col]) ? null : row[col];
    }
    return clean;
  });

  return {
    table: meta.name,
    columns: meta.columns,
    rows,
    totalRows: meta.rowCount,
    filteredRows,
    page: safePage,
    pageSize: safePageSize,
    totalPages,
  };
}

/** Every business table into one workbook, one sheet per table (used from the lock screen). */
function buildFullExportWorkbook(database) {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  const usedSheetNames = new Set();

  for (const { name, columns } of listExportableTables(database)) {
    // Excel sheet names: at most 31 characters and unique.
    let sheetName = name.slice(0, 31);
    for (let i = 2; usedSheetNames.has(sheetName); i++) sheetName = `${name.slice(0, 28)}_${i}`;
    usedSheetNames.add(sheetName);

    const sheet = workbook.addWorksheet(sheetName);
    sheet.addRow(columns);
    const select = `SELECT ${columns.map((c) => TABLE_NAME_SAFE(c)).join(', ')} FROM ${TABLE_NAME_SAFE(name)}`;
    for (const row of database.prepare(select).iterate()) {
      sheet.addRow(columns.map((c) => (Buffer.isBuffer(row[c]) ? null : row[c])));
    }
  }
  return workbook;
}

async function exportTableData(tableName, databaseOverride = null) {
  const database = databaseOverride || require('../database/db').db;
  const meta = listExportableTables(database).find((t) => t.name === tableName);
  if (!meta) {
    throw new Error('الجدول المطلوب غير متاح للتصدير');
  }
  const rows = readTableRows(database, meta.name, meta.columns);
  if (rows.length === 0) {
    throw new Error('هذا الجدول فارغ ولا توجد به بيانات للتصدير');
  }

  const defaultFileName = `foxcloud-${meta.name}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  const result = dialog.showSaveDialogSync({
    title: `تصدير بيانات (${meta.name})`,
    defaultPath: defaultFileName,
    filters: [
      { name: 'Excel Workbook', extensions: ['xlsx'] },
      { name: 'CSV UTF-8', extensions: ['csv'] },
    ],
  });
  if (!result) return { canceled: true };

  if (path.extname(result).toLowerCase() === '.csv') {
    writeCsvFile(result, rows);
  } else {
    await writeXlsxFile(result, meta.name.slice(0, 31), rows);
  }
  return { canceled: false, path: result, rowCount: rows.length };
}

async function exportAllData() {
  const { db } = require('../database/db');
  const result = dialog.showSaveDialogSync({
    title: 'تصدير كل بيانات المحل',
    defaultPath: `foxcloud-كل-البيانات-${new Date().toISOString().slice(0, 10)}.xlsx`,
    filters: [{ name: 'Excel Files', extensions: ['xlsx'] }],
  });
  if (!result) return { canceled: true };

  await buildFullExportWorkbook(db).xlsx.writeFile(result);
  return { canceled: false, path: result };
}

module.exports = {
  exportToExcel,
  exportToExcelOrCsv,
  exportAllData,
  exportTableData,
  buildFullExportWorkbook,
  listExportableTables,
  previewExportableTable,
};
