import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import RolesPage, { countChanges } from '../../src/pages/RolesPage.jsx';
import * as enterpriseApi from '../../src/api/enterprise.js';
import { getSectorPermissionCatalog } from '../../src/utils/sectorPermissions.js';

vi.mock('../../src/api/enterprise.js', () => ({
  getPermissionCatalog: vi.fn(),
  getSystemRoles: vi.fn(),
  createSystemRole: vi.fn(),
  setRolePermissions: vi.fn(),
}));

const ROLES = [
  { role_key: 'admin', role_name: 'مدير النظام (Admin)', is_system: 1, user_count: 1, permissions: ['*'] },
  { role_key: 'cashier', role_name: 'كاشير مبيعات (Cashier)', is_system: 1, user_count: 8, permissions: ['pos.view'] },
];

beforeEach(() => {
  vi.clearAllMocks();
  enterpriseApi.getPermissionCatalog.mockResolvedValue(null);
});

test('countChanges counts added and removed permissions', () => {
  expect(countChanges(['a', 'b'], ['b', 'c'])).toBe(2);
  expect(countChanges(['a'], ['a'])).toBe(0);
});

test('toggling a permission shows the unsaved bar and saves the draft', async () => {
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  enterpriseApi.setRolePermissions.mockResolvedValue(ROLES);
  render(<RolesPage />);

  fireEvent.click(await screen.findByRole('button', { name: /كاشير مبيعات/ }));
  fireEvent.click(screen.getByRole('switch', { name: /إتمام عملية بيع/ }));

  expect(screen.getByText(/1 تغييرات/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'حفظ الصلاحيات' }).at(-1));

  await waitFor(() => expect(enterpriseApi.setRolePermissions)
    .toHaveBeenCalledWith('cashier', ['pos.view', 'pos.sell']));
});

test('admin switches are locked', async () => {
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  render(<RolesPage />);
  expect(await screen.findByRole('switch', { name: /فتح شاشة الكاشير/ })).toBeDisabled();
});

test('uses permission catalog returned by the server instead of frontend defaults', async () => {
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  enterpriseApi.getPermissionCatalog.mockResolvedValue(getSectorPermissionCatalog('auto_workshop'));

  render(<RolesPage sectorKey="retail" />);

  expect(await screen.findByRole('heading', { name: 'المركبات وأوامر الشغل والصيانة' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'الاشتراكات والباقات' })).not.toBeInTheDocument();
});

test('warns the admin when enabling a dangerous permission and asks confirmation before saving', async () => {
  const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  enterpriseApi.setRolePermissions.mockResolvedValue(ROLES);
  enterpriseApi.getPermissionCatalog.mockResolvedValue(getSectorPermissionCatalog('auto_workshop'));

  render(<RolesPage />);

  fireEvent.click(await screen.findByRole('button', { name: /كاشير مبيعات/ }));
  fireEvent.click(screen.getByRole('switch', { name: /عرض التكاليف والأرباح وطلبات القطع/ }));

  expect(screen.getByRole('alert')).toHaveTextContent(/تحذير: الصلاحية .* خطيرة/);

  fireEvent.click(screen.getAllByRole('button', { name: 'حفظ الصلاحيات' }).at(-1));
  expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('تحذير أمان'));
  expect(enterpriseApi.setRolePermissions).not.toHaveBeenCalled();

  confirmSpy.mockReturnValue(true);
  fireEvent.click(screen.getAllByRole('button', { name: 'حفظ الصلاحيات' }).at(-1));
  await waitFor(() => expect(enterpriseApi.setRolePermissions)
    .toHaveBeenCalledWith('cashier', ['pos.view', 'workshop.costs']));
  confirmSpy.mockRestore();
});

test('grocery and gym sectors have strictly distinct, non-overlapping permissions', async () => {
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  enterpriseApi.getPermissionCatalog.mockResolvedValue(getSectorPermissionCatalog('grocery'));
  const { unmount } = render(<RolesPage />);

  expect(await screen.findByRole('heading', { name: 'شاشة الكاشير السريع والميزان (POS)' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'السلع والتشغيلات والصلاحية والمخزون' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'الموردون وفواتير التوريد' })).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: /عمل مرتجع من الكاشير/ })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'العضويات والاشتراكات وبوابة الجيم' })).not.toBeInTheDocument();
  unmount();

  enterpriseApi.getPermissionCatalog.mockResolvedValue(getSectorPermissionCatalog('subscriptions_gym'));
  render(<RolesPage />);
  expect(await screen.findByRole('heading', { name: 'العضويات والاشتراكات وبوابة الجيم' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'جدول الحصص والتدريب الشخصي (PT)' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'الموردون وفواتير التوريد' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'العروض والخصومات' })).not.toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: /عمل مرتجع من الكاشير/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: /تحويل مخزون بين الفروع/ })).not.toBeInTheDocument();
});

test.each([
  ['auto_workshop', ['المركبات وأوامر الشغل والصيانة', 'قطع الغيار والمخزون'], ['الاشتراكات والباقات', 'القضايا والمحاكم', 'العمولات والحوافز']],
  ['law_firm', ['القضايا والمحاكم', 'الموكلون والتوكيلات'], ['شاشة الكاشير والمبيعات (POS)', 'المركبات وأوامر الشغل والصيانة']],
  ['subscriptions_gym', ['العضويات والاشتراكات وبوابة الجيم', 'جدول الحصص والتدريب الشخصي (PT)'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم', 'الموردون والمشتريات']],
  ['cafe_restaurant', ['شاشة الكاشير والمطبخ والطاولات (POS)', 'التقارير وتكلفة الوجبات'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم', 'الاشتراكات والباقات']],
  ['salon_barbershop', ['كراسي الصالون والخدمات والكاشير', 'عمولات المصففين والحلاقين'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم']],
  ['grocery', ['شاشة الكاشير السريع والميزان (POS)', 'السلع والتشغيلات والصلاحية والمخزون'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم', 'العضويات والاشتراكات وبوابة الجيم']],
  ['crm', ['العملاء والصفقات وعروض الأسعار (CRM)', 'تقارير وتحليلات CRM'], ['شاشة الكاشير والمبيعات (POS)', 'المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم']],
  ['retail', ['شاشة الكاشير والمبيعات (POS)', 'إدارة المنتجات والمخزون'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم']],
  ['custom', ['شاشة الكاشير والمبيعات (POS)', 'الاشتراكات والباقات'], ['المركبات وأوامر الشغل والصيانة', 'القضايا والمحاكم']],
])('sector %s renders tailored modules without cross-sector leakage', async (sectorKey, expectedModules, excludedModules) => {
  enterpriseApi.getSystemRoles.mockResolvedValue(ROLES);
  enterpriseApi.getPermissionCatalog.mockResolvedValue(getSectorPermissionCatalog(sectorKey));
  render(<RolesPage />);

  expect(await screen.findByRole('heading', { name: expectedModules[0] })).toBeInTheDocument();
  for (const name of expectedModules) {
    expect(screen.getByRole('heading', { name })).toBeInTheDocument();
  }
  for (const name of excludedModules) {
    expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument();
  }
});
