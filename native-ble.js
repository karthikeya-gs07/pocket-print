// native-ble.js — Bluetooth for the iPhone app.
// iPhone browsers have no Web Bluetooth, so the native app (Capacitor) uses the
// @capacitor-community/bluetooth-le plugin instead. This file wraps that plugin in the same shape as
// the browser's Web Bluetooth API (requestDevice → device.gatt → services → characteristics), so
// printer.js runs unchanged on both: in a browser it uses navigator.bluetooth, in the app it uses
// window.nativeBluetooth from here. In a browser this file does nothing.

(function () {
  const cap = window.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;
  const plugin = window.capacitorCommunityBluetoothLe;
  const ble = plugin && plugin.BleClient;
  if (!ble) return;
  const uuid = s => (typeof s === 'number' ? plugin.numberToUUID(s) : String(s).toLowerCase());

  let ready = null;
  const init = () => (ready ||= ble.initialize());

  // Turn a Web Bluetooth filter list into the plugin's request (name prefixes and exact names).
  function toRequest(opts) {
    const req = { optionalServices: (opts.optionalServices || []).map(uuid) };
    const f = (opts.filters || [])[0];
    if (f && f.name) req.name = f.name;
    else if (f && f.namePrefix) req.namePrefix = f.namePrefix;   // iOS matches case-sensitively; "Peri" covers this printer
    return req;
  }

  function makeDevice(info) {
    const listeners = new Set();
    const device = {
      id: info.deviceId,
      name: info.name || '',
      _mtu: 23,
      addEventListener(type, fn) { if (type === 'gattserverdisconnected') listeners.add(fn); },
      removeEventListener(type, fn) { listeners.delete(fn); },
      gatt: {
        connected: false,
        async connect() {
          await init();
          await ble.connect(device.id, () => {
            device.gatt.connected = false;
            for (const fn of listeners) { try { fn({ target: device }); } catch {} }
          });
          device.gatt.connected = true;
          try { device._mtu = await ble.getMtu(device.id); } catch { device._mtu = 23; }
          return device.gatt;
        },
        disconnect() { device.gatt.connected = false; ble.disconnect(device.id).catch(() => {}); },
        async getPrimaryServices() {
          const services = await ble.getServices(device.id);
          return services.map(s => makeService(device, s));
        },
      },
    };
    return device;
  }

  function makeService(device, s) {
    return {
      uuid: s.uuid,
      async getCharacteristics() { return s.characteristics.map(c => makeCharacteristic(device, s.uuid, c)); },
    };
  }

  function makeCharacteristic(device, serviceUuid, c) {
    const listeners = new Set();
    const p = c.properties || {};
    const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      uuid: c.uuid,
      properties: { write: !!p.write, writeWithoutResponse: !!p.writeWithoutResponse, notify: !!p.notify, read: !!p.read },
      // Largest unconfirmed write the link carries in one packet (ATT MTU − 3). printer.js keeps
      // chunks at or below this, so iOS never has to cut a write short.
      get maxWriteWithoutResponse() { return Math.max(20, (device._mtu || 23) - 3); },
      writeValueWithResponse: bytes => ble.write(device.id, serviceUuid, c.uuid, view(bytes)),
      writeValueWithoutResponse: bytes => ble.writeWithoutResponse(device.id, serviceUuid, c.uuid, view(bytes)),
      async startNotifications() {
        await ble.startNotifications(device.id, serviceUuid, c.uuid, value => {
          for (const fn of listeners) { try { fn({ target: { value } }); } catch {} }
        });
      },
      addEventListener(type, fn) { if (type === 'characteristicvaluechanged') listeners.add(fn); },
      removeEventListener(type, fn) { listeners.delete(fn); },
    };
  }

  const known = new Map();   // devices picked in this app session, for reconnecting without the picker
  window.nativeBluetooth = {
    native: true,
    async requestDevice(opts) {
      await init();
      // On iPhone the plugin scans and shows the system list of matching printers.
      const info = await ble.requestDevice(opts.acceptAllDevices ? { optionalServices: toRequest(opts).optionalServices } : toRequest(opts));
      const d = known.get(info.deviceId) || makeDevice(info);
      known.set(d.id, d); return d;
    },
    async getDevices() { return [...known.values()]; },
  };
})();
