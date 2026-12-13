jest.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: jest.fn() },
  ipcRenderer: { invoke: jest.fn() },
}));

const { contextBridge, ipcRenderer } = require('electron');
require('../../electron/preload');

describe('Enterprise preload API', () => {
  test('sends the role payload in the shape expected by the main-process handler', async () => {
    const api = contextBridge.exposeInMainWorld.mock.calls[0][1];
    const payload = {
      roleKey: 'floor_manager',
      roleName: 'مدير صالة',
      description: 'إدارة الصالة',
    };

    await api.createSystemRole(payload);

    expect(ipcRenderer.invoke).toHaveBeenCalledWith('enterprise:createRole', payload);
  });

  // The delivery inbox screen calls these with one object. The handlers read payload.id, so an object
  // arriving as the id made "accept" answer "الطلب غير موجود" for an order that existed.
  test('delivery decisions keep the id a plain value for the main-process handlers', async () => {
    const api = contextBridge.exposeInMainWorld.mock.calls[0][1];

    await api.acceptDeliveryOrder({ id: 7, mappings: { 0: '3' } });
    await api.rejectDeliveryOrder({ id: 7, reason: 'الصنف خلص' });
    await api.updateDeliveryOrderDetails({ id: 7, data: { phone: '010' } });

    expect(ipcRenderer.invoke).toHaveBeenCalledWith('delivery:acceptOrder', { id: 7, mappings: { 0: '3' } });
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('delivery:rejectOrder', { id: 7, reason: 'الصنف خلص' });
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('delivery:updateOrderDetails', { id: 7, data: { phone: '010' } });
  });
});
