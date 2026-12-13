import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import RestaurantSettingsCard from '../../src/components/settings/RestaurantSettingsCard.jsx';

const saveSettings = vi.fn();
let settings = {};

vi.mock('../../src/contexts/SettingsContext.jsx', () => ({ useSettings: () => ({ settings, saveSettings }) }));
vi.mock('../../src/api/printing.js', () => ({ getPrinters: { ifAvailable: () => Promise.resolve([{ name: 'KITCHEN-1' }, { name: 'BAR-1' }]) } }));
vi.mock('../../src/api/products.js', () => ({
  getAllCategories: { ifAvailable: () => Promise.resolve([{ id: 1, name: 'مشروبات' }, { id: 2, name: 'مشويات' }]) },
}));

const lastSaved = () => saveSettings.mock.calls.at(-1)[0];

describe('RestaurantSettingsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saveSettings.mockResolvedValue({ success: true });
    settings = {
      kitchen_printer_name: 'KITCHEN-1', service_charge_percent: '12', delivery_fee: '15',
      prep_stations: JSON.stringify([{ name: 'البار', printer: 'BAR-1', categoryIds: [1] }]),
    };
  });

  test('loads the saved printer, stations, service charge and delivery fee', async () => {
    render(<RestaurantSettingsCard />);
    expect(await screen.findByDisplayValue('البار')).toBeInTheDocument();
    expect(screen.getByLabelText('طابعة المطبخ الرئيسية')).toHaveValue('KITCHEN-1');
    expect(screen.getByLabelText('طابعة المحطة 1')).toHaveValue('BAR-1');
    expect(screen.getByDisplayValue('12')).toBeInTheDocument();
    expect(screen.getByDisplayValue('15')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'مشروبات' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'مشويات' })).not.toBeChecked();
  });

  test('adds a station, picks its categories and saves everything as the settings the kitchen reads', async () => {
    render(<RestaurantSettingsCard />);
    await screen.findByDisplayValue('البار');
    fireEvent.click(screen.getByText('+ محطة جديدة'));
    fireEvent.change(screen.getByLabelText('اسم المحطة 2'), { target: { value: '  الشواية ' } });
    fireEvent.change(screen.getByLabelText('طابعة المحطة 2'), { target: { value: 'KITCHEN-1' } });
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: 'مشويات' })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'مشويات' })[1]);
    fireEvent.click(screen.getByText('حفظ إعدادات المطعم'));
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
    expect(lastSaved()).toMatchObject({ kitchen_printer_name: 'KITCHEN-1', service_charge_percent: '12', delivery_fee: '15' });
    expect(JSON.parse(lastSaved().prep_stations)).toEqual([
      { name: 'البار', printer: 'BAR-1', categoryIds: [1] },
      { name: 'الشواية', printer: 'KITCHEN-1', categoryIds: [2] },
    ]);
    expect(await screen.findByText('تم حفظ إعدادات المطعم')).toBeInTheDocument();
  });

  test('a category belongs to one station only: picking it on another station takes it from the first', async () => {
    render(<RestaurantSettingsCard />);
    await screen.findByDisplayValue('البار');
    fireEvent.click(screen.getByText('+ محطة جديدة'));
    fireEvent.change(screen.getByLabelText('اسم المحطة 2'), { target: { value: 'عصائر' } });
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: 'مشروبات' })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'مشروبات' })[1]);
    const [first, second] = screen.getAllByRole('checkbox', { name: 'مشروبات' });
    expect(first).not.toBeChecked();
    expect(second).toBeChecked();
  });

  test('two stations with the same name, a bad service percent or a bad fee are refused before saving', async () => {
    render(<RestaurantSettingsCard />);
    await screen.findByDisplayValue('البار');
    fireEvent.click(screen.getByText('+ محطة جديدة'));
    fireEvent.change(screen.getByLabelText('اسم المحطة 2'), { target: { value: 'البار' } });
    fireEvent.click(screen.getByText('حفظ إعدادات المطعم'));
    expect(await screen.findByRole('alert')).toHaveTextContent('محطتين بنفس الاسم');

    fireEvent.click(screen.getAllByText('حذف')[1]);
    fireEvent.change(screen.getByDisplayValue('12'), { target: { value: '31' } });
    fireEvent.click(screen.getByText('حفظ إعدادات المطعم'));
    expect(await screen.findByRole('alert')).toHaveTextContent('من 0 لـ 30%');

    fireEvent.change(screen.getByDisplayValue('31'), { target: { value: '10' } });
    fireEvent.change(screen.getByDisplayValue('15'), { target: { value: '-5' } });
    fireEvent.click(screen.getByText('حفظ إعدادات المطعم'));
    expect(await screen.findByRole('alert')).toHaveTextContent('رسوم التوصيل غير صالحة');
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('a nameless station is dropped on save and a failed save shows the error', async () => {
    saveSettings.mockResolvedValueOnce({ success: false, error: 'مفيش صلاحية' });
    render(<RestaurantSettingsCard />);
    await screen.findByDisplayValue('البار');
    fireEvent.click(screen.getByText('+ محطة جديدة'));
    fireEvent.click(screen.getByText('حفظ إعدادات المطعم'));
    expect(await screen.findByRole('alert')).toHaveTextContent('مفيش صلاحية');
    expect(JSON.parse(lastSaved().prep_stations)).toHaveLength(1);
  });

  test('stations can be removed', async () => {
    render(<RestaurantSettingsCard />);
    await screen.findByDisplayValue('البار');
    fireEvent.click(screen.getByText('حذف'));
    expect(screen.queryByDisplayValue('البار')).not.toBeInTheDocument();
  });
});
