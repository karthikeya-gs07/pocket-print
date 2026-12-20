// Peripage BLE printer driver (Web Bluetooth).
// Commands follow the community-documented Peripage protocol (ESC/POS-like raster).
// The write characteristic is discovered at runtime so slightly different firmwares still work.

// Web Bluetooth only lets a page see services it lists up front, so cast a wide net:
// services used by Peripage and other small thermal printers.
const CANDIDATE_SERVICES = [
  0xff00, 0xffe0, 0xfff0, 0xae30, 0xae00, 0xaf30, 0x18f0, 0xfee7, 0xff10, 0xffb0, 0xffc0, 0xffd0,
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  '0000fe59-0000-1000-8000-00805f9b34fb',
];

// Bluetooth: the browser's Web Bluetooth, or in the iPhone app the native bridge (native-ble.js),
// which has the same shape.
const bt = () => window.nativeBluetooth || navigator.bluetooth;

class PeripagePrinter {
  constructor() {
    this.device = null;
    this.char = null;
    // How bytes reach the printer (chosen per connection in _pickMode):
    //  'fast' = write without response, in 100-byte chunks. Proven on Peri-page_4661 (first real
    //           prints, 2026-12-20). Confirmed writes kept the motor jerking, and a 180-byte confirmed
    //           write made the printer drop the Bluetooth link, so they are only used when a printer
    //           offers nothing else.
    //  'ack'  = write with response, same chunk size.
    this.mode = null;
    this.chunkSize = 100;   // bytes per write: what this printer's link takes in one go
    this.delayMs = 0;       // extra gap after each chunk; 0 = rely on the steady schedule only
    this.rowsPerSec = 80;   // steady send rate, close to the print head's speed; 0 = no limit
    this.leadRows = 64;     // sent up front so the printer always has something queued (no stop-start)
    this.leadBytes = 3136;  // …but never more than this: 64 rows of A6 (384 px), which this printer takes.
                            // On wider paper (A6+, 576 px) 64 rows would overfill its buffer at the start.
    this.paused = false;    // set when the printer asks us to wait (flow control)
    this.pauseLimitMs = 15000;  // a printer that says "wait" this long has a problem: stop cleanly
    this.notifyChars = [];
    this.log = [];          // what the printer reported, shown in the app for troubleshooting
    this.onLog = null;
  }

  _note(line) {
    this.log.push(line);
    console.log('[printer]', line);
    if (this.onLog) this.onLog(this.log.join('\n'));
  }

  get connected() {
    return !!(this.device && this.device.gatt.connected && this.char);
  }

  // exactName: when known (e.g. from a scanned QR), the chooser shows only that printer.
  // showAll: list every nearby Bluetooth device, for printers with an unexpected name.
  async connect(exactName, showAll = false) {
    this.log = [];
    const opts = showAll
      ? { acceptAllDevices: true, optionalServices: CANDIDATE_SERVICES }
      : {
          filters: exactName
            ? [{ name: exactName }]
            // Matches names like "Peri-page_4661_ble", "PeriPage_4661", "PERIPAGE+..."
            : [{ namePrefix: 'Peri' }, { namePrefix: 'peri' }, { namePrefix: 'PERI' }],
          optionalServices: CANDIDATE_SERVICES,
        };
    const device = await bt().requestDevice(opts);
    return this._attach(device);
  }

  // Reconnect without the chooser to a printer this browser was allowed before.
  // Only works where the browser supports getDevices(); returns null otherwise.
  async reconnect(name) {
    if (!bt() || !bt().getDevices) return null;
    const devices = await bt().getDevices();
    const device = devices.find(d => !name || d.name === name);
    if (!device) return null;
    return this._attach(device);
  }

  async _attach(device) {
    this.device = device;
    this._note(`Picked: ${device.name || '(no name)'}`);
    let server;
    try {
      server = await device.gatt.connect();
    } catch (e) {
      this._note('Link failed: ' + e.message);
      throw new Error('The printer was found but refused the connection. If it is paired in your Bluetooth settings, choose "Forget This Device" there, turn the printer off and on, and try again.');
    }
    this._note('Linked. Looking for a print channel…');
    this.char = await this._findWritable(server);
    if (!this.char) throw new Error('Connected, but found no print channel. Open "Connection details" in Printer settings and send them to me.');
    this._note(`Using channel ${this.char.uuid}`);
    this.mode = null;          // chosen again for this printer on the first write
    this.paused = false;
    await this._listen();
    return device.name || 'printer';
  }

  async _findWritable(server) {
    let services = [];
    try { services = await server.getPrimaryServices(); }
    catch (e) { this._note('No known services visible: ' + e.message); return null; }
    let best = null;
    this.notifyChars = [];
    for (const s of services) {
      this._note(`Service ${s.uuid}`);
      let chars = [];
      try { chars = await s.getCharacteristics(); } catch { continue; }
      for (const c of chars) {
        const p = c.properties;
        const flags = [p.write && 'write', p.writeWithoutResponse && 'write-fast', p.notify && 'notify', p.read && 'read'].filter(Boolean).join(', ');
        this._note(`  channel ${c.uuid} (${flags || 'none'})`);
        if (p.notify) this.notifyChars.push(c);
        if (!best && (p.writeWithoutResponse || p.write)) best = c;
        // Prefer the well-known Peripage write characteristic if present.
        if (c.uuid.startsWith('0000ff02') && (p.write || p.writeWithoutResponse)) best = c;
      }
    }
    return best;
  }

  // Many small printers send status bytes while printing. XOFF (0x13) = "buffer full, wait",
  // XON (0x11) = "go on". We honour those and log anything else for troubleshooting.
  async _listen() {
    let logged = 0;
    for (const c of this.notifyChars) {
      try {
        await c.startNotifications();
        c.addEventListener('characteristicvaluechanged', e => {
          const b = new Uint8Array(e.target.value.buffer);
          for (const x of b) {
            if (x === 0x13) this.paused = true;
            else if (x === 0x11) this.paused = false;
          }
          if (logged++ < 30) this._note(`Printer says (${c.uuid.slice(4, 8)}): ${[...b].map(x => x.toString(16).padStart(2, '0')).join(' ')}`);
        });
        this._note(`Listening on ${c.uuid}`);
      } catch (e) { this._note(`Could not listen on ${c.uuid}: ${e.message}`); }
    }
  }

  // The printer said "wait" (XOFF). Wait for "go on" (XON). Never send into a full buffer: that is
  // exactly what turns the rest of a print into gibberish. If it never resumes, stop the print cleanly.
  async _waitIfPaused() {
    const t0 = performance.now();
    while (this.paused) {
      if (performance.now() - t0 > this.pauseLimitMs) {
        this.paused = false;
        throw new Error('The printer asked to wait and never resumed, so the print was stopped before it could turn into gibberish. Check the paper and the battery, then print again.');
      }
      await sleep(10);
    }
    // Shift the schedule by the pause, so we don't rush to "catch up" (a burst would overflow it),
    // and slow the rest of this print by 15%: the printer just told us we were ahead of its head.
    // (Shift first, then rebase the rate, so the pause itself isn't counted as sending time.)
    if (this._job) {
      this._job.start += performance.now() - t0;
      this._job.slow *= 0.85;
      this._setRate(this._baseRate() * this._job.slow);
      this._note(`Printer asked to wait: slowing this print to ${Math.round(this._job.rate)} rows/s`);
    }
  }

  disconnect() {
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect();
  }

  // Pick how to send. Unconfirmed writes keep the head fed smoothly; the steady schedule, the head
  // start and the printer's own "wait" signal keep it from overflowing.
  _pickMode() {
    const p = this.char.properties;
    this.mode = p.writeWithoutResponse ? 'fast' : 'ack';
    this._chunk = Math.max(20, Math.min(180, this.chunkSize | 0));
    // In the iPhone app the link's real packet size is known: never send an unconfirmed write larger
    // than one packet (iOS would cut it short and the print would turn to gibberish).
    if (this.mode === 'fast' && this.char.maxWriteWithoutResponse) this._chunk = Math.min(this._chunk, this.char.maxWriteWithoutResponse);
    this._note(`Sending ${this.mode === 'ack' ? 'confirmed' : 'unconfirmed'} chunks of ${this._chunk} bytes`);
  }

  async _writeChunk(part) {
    const lost = () => new Error('The printer disconnected during the print, so it was stopped before it could print gibberish. Make sure the printer is on and close by, then print again (it reconnects by itself).');
    if (!this.connected) throw lost();
    try {
      if (this.mode === 'ack') await this.char.writeValueWithResponse(part);
      else await this.char.writeValueWithoutResponse(part);
    } catch (e) {
      if (!this.connected || /disconnected|not connected/i.test(e.message)) throw lost();
      throw e;
    }
  }

  // The printer drops an idle Bluetooth link after a while (or when it goes to sleep). Before a
  // print, bring the link back to the same printer without asking the user to pick it again.
  async ensureConnected() {
    if (this.connected) return true;
    if (!this.device) return false;
    this._note('Link was down: reconnecting before printing…');
    try { await this._attach(this.device); return this.connected; }
    catch (e) { this._note('Reconnect failed: ' + e.message); return false; }
  }

  // Change the send rate mid-job without a jump: keep the rows already "due" where they are.
  _setRate(rate) {
    const job = this._job; if (!job) return;
    const now = performance.now();
    const due = Math.max(0, (now - job.start) / 1000 * job.rate);
    job.rate = Math.max(20, rate);
    job.start = now - due / job.rate * 1000;
  }

  // Send bytes. `rows` = how many printed rows these bytes make (0 for commands). The bytes are
  // spread over a single steady schedule, chunk by chunk, so the head is fed evenly: never faster
  // than it prints (no overflow, no gibberish), never in bursts with gaps (no stop-start jitter).
  async _write(bytes, rows = 0) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!this.mode) this._pickMode();
    const job = this._job;
    const rows0 = job ? job.rows : 0;
    for (let i = 0; i < data.length; ) {
      if (this.paused) await this._waitIfPaused();
      const part = data.subarray(i, i + this._chunk);
      if (job && this.rowsPerSec > 0) {
        const sent = rows0 + rows * (i / data.length);          // rows already handed over
        const due = job.start + Math.max(0, sent - (job.lead ?? this.leadRows)) / job.rate * 1000;
        const wait = due - performance.now();
        if (wait > 1) await sleep(wait);
      }
      await this._writeChunk(part);
      i += part.length;
      if (this.delayMs) await sleep(this.delayMs);
    }
    if (job) job.rows = rows0 + rows;
  }

  reset() { return this._write([0x10, 0xff, 0xfe, 0x01, ...new Array(12).fill(0)]); }
  // Darker printing heats each line for longer, so the head moves more slowly: send slower on Dark
  // (assumed 25% slower; Light and Normal are treated alike). Changes mid-job (the test grid) too.
  async setDarkness(level) {
    this._dark = Math.max(0, Math.min(2, level));
    await this._write([0x10, 0xff, 0x10, 0x00, this._dark]);
    if (this._job) this._setRate(this._baseRate() * this._job.slow);
  }
  _baseRate() { return (this.rowsPerSec || 1) * (this._dark === 2 ? 0.75 : 1); }

  async feed(lines) {
    let n = lines;
    while (n > 0) {
      const step = Math.min(255, n);
      await this._write([0x1b, 0x4a, step]);
      n -= step;
    }
  }

  // bits: Uint8Array of packed rows (1 = black, MSB first), widthBytes per row.
  // The printer prints slower than Bluetooth can send and its buffer is small. Too fast: bytes get
  // dropped and the rest prints as garbage. Too slow: the head runs dry and the motor jerks.
  // So: send a head start (leadRows), then the image at a steady rate close to the print speed.
  // Call once per print so pacing runs continuously across several printRaster calls
  // (e.g. the test grid, which changes darkness between bands).
  beginJob() { this._job = { start: performance.now(), rows: 0, rate: this._baseRate(), slow: 1 }; }
  endJob() { this._job = null; }

  async printRaster(bits, widthBytes, height, onProgress) {
    if (!Number.isInteger(widthBytes) || widthBytes <= 0) throw new Error('Image width must be a whole number of bytes (a multiple of 8 dots).');
    if (bits.length < widthBytes * height) throw new Error('Image data is shorter than its size says, so it was not sent.');
    const ROWS = 8;   // small, self-contained bands: each carries its own size header
    if (!this._job) this.beginJob();
    this._job.lead = Math.min(this.leadRows, Math.floor(this.leadBytes / (widthBytes + 1)));
    for (let y = 0; y < height; y += ROWS) {
      const h = Math.min(ROWS, height - y);
      const header = [0x1d, 0x76, 0x30, 0x00, widthBytes & 0xff, widthBytes >> 8, h & 0xff, h >> 8];
      const band = bits.subarray(y * widthBytes, (y + h) * widthBytes);
      const msg = new Uint8Array(header.length + band.length);
      msg.set(header, 0); msg.set(band, header.length);
      await this._write(msg, h);
      if (onProgress) onProgress(Math.min(1, (y + h) / height));
    }
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

window.PeripagePrinter = PeripagePrinter;
