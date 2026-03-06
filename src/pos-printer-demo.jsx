import { useState, useRef, useEffect, useCallback } from "react";

// ─── Minimal ESC/POS encoder (no npm needed in demo) ───────────────────────
const ESC = 0x1b;
const GS  = 0x1d;

function buildReceipt(items, storeName, cashierName, paymentMethod) {
  const lines = [];
  const push  = (...bytes) => lines.push(...bytes);
  const text  = (str)      => str.split("").forEach(c => push(c.charCodeAt(0)));
  const crlf  = ()         => push(0x0a);
  const bold  = (on)       => push(ESC, 0x45, on ? 1 : 0);
  const align = (a)        => push(ESC, 0x61, a === "c" ? 1 : a === "r" ? 2 : 0);
  const size  = (w, h)     => push(GS, 0x21, ((w - 1) << 4) | (h - 1));
  const cut   = ()         => push(GS, 0x56, 0x41, 0x10);
  const drawer = ()        => push(ESC, 0x70, 0, 60, 255);

  // Header
  align("c"); bold(true); size(2, 2);
  text(storeName); crlf();
  size(1, 1); bold(false);
  text("--------------------------------"); crlf();
  const now = new Date();
  text(now.toLocaleString()); crlf();
  text(`Cashier: ${cashierName}`); crlf();
  text("--------------------------------"); crlf();

  // Items
  align("l");
  let subtotal = 0;
  items.forEach(({ name, qty, price }) => {
    const total = qty * price;
    subtotal += total;
    const left  = `${qty}x ${name}`;
    const right = `$${total.toFixed(2)}`;
    const pad   = 32 - left.length - right.length;
    text(left + " ".repeat(Math.max(1, pad)) + right); crlf();
  });

  // Totals
  text("--------------------------------"); crlf();
  const tax   = subtotal * 0.08;
  const total = subtotal + tax;

  const row = (label, val) => {
    const r = `$${val.toFixed(2)}`;
    const p = 32 - label.length - r.length;
    text(label + " ".repeat(Math.max(1, p)) + r); crlf();
  };
  row("Subtotal", subtotal);
  row("Tax (8%)", tax);
  bold(true); row("TOTAL", total); bold(false);
  text(`Payment: ${paymentMethod}`); crlf();
  text("--------------------------------"); crlf();

  // Footer
  align("c");
  text("Thank you for your purchase!"); crlf();
  text("Please come again"); crlf();
  crlf(); crlf(); crlf();
  cut();
  drawer();

  return new Uint8Array(lines);
}

// ─── Connection state machine ───────────────────────────────────────────────
const CONN_IDLE       = "idle";
const CONN_CONNECTING = "connecting";
const CONN_CONNECTED  = "connected";
const CONN_ERROR      = "error";

// ─── Default cart ───────────────────────────────────────────────────────────
const DEFAULT_ITEMS = [
  { id: 1, name: "Cappuccino",    qty: 2, price: 4.50 },
  { id: 2, name: "Blueberry Muffin", qty: 1, price: 3.25 },
  { id: 3, name: "Green Tea",     qty: 1, price: 3.00 },
];

// ═══════════════════════════════════════════════════════════════════════════
export default function POSPrinterDemo() {
  const [tab,          setTab]          = useState("connect");   // connect | receipt | log
  const [connType,     setConnType]     = useState("usb");       // usb | serial | bluetooth | network
  const [connState,    setConnState]    = useState(CONN_IDLE);
  const [networkHost,  setNetworkHost]  = useState("192.168.1.100");
  const [networkPort,  setNetworkPort]  = useState("9100");
  const [items,        setItems]        = useState(DEFAULT_ITEMS);
  const [storeName,    setStoreName]    = useState("My Coffee Shop");
  const [cashierName,  setCashierName]  = useState("Alex");
  const [payment,      setPayment]      = useState("Cash");
  const [logs,         setLogs]         = useState([]);
  const [printing,     setPrinting]     = useState(false);
  const [lastPrintOk,  setLastPrintOk]  = useState(null);

  const deviceRef   = useRef(null);   // raw USB/Serial/BT device
  const printerRef  = useRef(null);   // library printer instance (simulated here)
  const logEndRef   = useRef(null);

  const log = useCallback((msg, type = "info") => {
    const ts = new Date().toLocaleTimeString();
    setLogs(prev => [...prev, { ts, msg, type }]);
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // ── Check browser support ─────────────────────────────────────────────
  const support = {
    usb:       typeof navigator !== "undefined" && !!navigator.usb,
    serial:    typeof navigator !== "undefined" && !!navigator.serial,
    bluetooth: typeof navigator !== "undefined" && !!navigator.bluetooth,
    network:   true,
  };

  // ── Connect ──────────────────────────────────────────────────────────
  async function handleConnect() {
    setConnState(CONN_CONNECTING);
    log(`Initiating ${connType.toUpperCase()} connection…`);
    try {
      if (connType === "usb") {
        if (!support.usb) throw new Error("WebUSB not supported in this browser.");
        log("Requesting USB device — pick your printer in the browser dialog.");
        const device = await navigator.usb.requestDevice({ filters: [] });
        await device.open();
        if (device.configuration === null) await device.selectConfiguration(1);
        await device.claimInterface(0);
        deviceRef.current = device;
        log(`USB connected: ${device.manufacturerName || "Unknown"} – ${device.productName || "Printer"}`, "success");
      } else if (connType === "serial") {
        if (!support.serial) throw new Error("Web Serial not supported in this browser.");
        log("Requesting Serial port — pick your port in the browser dialog.");
        const port = await navigator.serial.requestPort();
        await port.open({ baudRate: 9600 });
        deviceRef.current = port;
        log("Serial port opened at 9600 baud.", "success");
      } else if (connType === "bluetooth") {
        if (!support.bluetooth) throw new Error("WebBluetooth not supported in this browser.");
        log("Scanning for Bluetooth printers…");
        const device = await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: ["000018f0-0000-1000-8000-00805f9b34fb"],
        });
        const server = await device.gatt.connect();
        deviceRef.current = { device, server };
        log(`Bluetooth connected: ${device.name || "BLE Printer"}`, "success");
      } else {
        // Network — no actual TCP socket from browser JS; simulate + note limitation
        log(`Network: will send ESC/POS to ${networkHost}:${networkPort} (requires CORS proxy or WebSocket bridge in production).`, "warn");
        deviceRef.current = { host: networkHost, port: parseInt(networkPort) };
        log(`Network printer configured at ${networkHost}:${networkPort}`, "success");
      }
      setConnState(CONN_CONNECTED);
      printerRef.current = { type: connType, device: deviceRef.current };
    } catch (err) {
      log(`Connection failed: ${err.message}`, "error");
      setConnState(CONN_ERROR);
    }
  }

  function handleDisconnect() {
    try {
      if (connType === "usb" && deviceRef.current) {
        deviceRef.current.close().catch(() => {});
      } else if (connType === "serial" && deviceRef.current) {
        deviceRef.current.close().catch(() => {});
      } else if (connType === "bluetooth" && deviceRef.current?.server) {
        deviceRef.current.server.disconnect();
      }
    } catch (_) {}
    deviceRef.current  = null;
    printerRef.current = null;
    setConnState(CONN_IDLE);
    log("Disconnected.");
  }

  // ── Print ─────────────────────────────────────────────────────────────
  async function handlePrint(openDrawer = false) {
    if (connState !== CONN_CONNECTED) {
      log("Not connected. Connect to a printer first.", "error");
      return;
    }
    setPrinting(true);
    log("Building ESC/POS receipt…");
    const data = buildReceipt(items, storeName, cashierName, payment);
    log(`Receipt bytes: ${data.byteLength} bytes`);
    try {
      const p = printerRef.current;
      if (p.type === "usb") {
        const iface = p.device.configuration.interfaces[0];
        const ep    = iface.alternate.endpoints.find(e => e.direction === "out");
        if (!ep) throw new Error("No OUT endpoint found on USB device.");
        const result = await p.device.transferOut(ep.endpointNumber, data);
        if (result.status !== "ok") throw new Error(`USB transfer status: ${result.status}`);
      } else if (p.type === "serial") {
        const writer = p.device.writable.getWriter();
        await writer.write(data);
        writer.releaseLock();
      } else if (p.type === "bluetooth") {
        const svc  = await p.device.server.getPrimaryService("000018f0-0000-1000-8000-00805f9b34fb");
        const char = await svc.getCharacteristic("00002af1-0000-1000-8000-00805f9b34fb");
        // BLE write in chunks of 512
        const chunkSize = 512;
        for (let i = 0; i < data.length; i += chunkSize) {
          await char.writeValue(data.slice(i, i + chunkSize));
        }
      } else {
        // Network: in a real app use a WebSocket→TCP bridge
        log("Network: ESC/POS bytes ready. In production, forward via ws://bridge → TCP:9100.", "warn");
        log(`Simulated send to ${p.device.host}:${p.device.port} (${data.byteLength} bytes)`, "info");
      }
      log("✓ Receipt sent successfully!", "success");
      if (openDrawer) log("✓ Cash drawer open command sent.", "success");
      setLastPrintOk(true);
    } catch (err) {
      log(`Print error: ${err.message}`, "error");
      setLastPrintOk(false);
    }
    setPrinting(false);
  }

  // ── Cart helpers ──────────────────────────────────────────────────────
  function updateItem(id, field, val) {
    setItems(prev => prev.map(it => it.id === id ? { ...it, [field]: field === "qty" || field === "price" ? parseFloat(val) || 0 : val } : it));
  }
  function removeItem(id) { setItems(prev => prev.filter(it => it.id !== id)); }
  function addItem() {
    setItems(prev => [...prev, { id: Date.now(), name: "New Item", qty: 1, price: 1.00 }]);
  }
  const subtotal = items.reduce((s, it) => s + it.qty * it.price, 0);
  const tax      = subtotal * 0.08;
  const total    = subtotal + tax;

  // ── Render ────────────────────────────────────────────────────────────
  const connColor = { idle: "#6b7280", connecting: "#f59e0b", connected: "#10b981", error: "#ef4444" }[connState];
  const connLabel = { idle: "Not Connected", connecting: "Connecting…", connected: "Connected", error: "Error" }[connState];

  return (
    <div style={{ fontFamily: "'Courier New', Courier, monospace", background: "#0f0f0f", minHeight: "100vh", color: "#e5e5e5", padding: 0, margin: 0 }}>

      {/* Top bar */}
      <header style={{ background: "#1a1a1a", borderBottom: "2px solid #2a2a2a", padding: "0 24px", display: "flex", alignItems: "center", justifyContent: "space-between", height: 56 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 22, letterSpacing: 3, fontWeight: 700, color: "#fff" }}>⬛ POS</span>
          <span style={{ fontSize: 11, color: "#555", letterSpacing: 2, textTransform: "uppercase" }}>Printer Demo</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: connColor, display: "inline-block", boxShadow: `0 0 6px ${connColor}` }} />
          <span style={{ fontSize: 11, color: connColor, letterSpacing: 1, textTransform: "uppercase" }}>{connLabel}</span>
          {connState === CONN_CONNECTED && (
            <button onClick={handleDisconnect} style={{ marginLeft: 8, background: "transparent", border: "1px solid #ef4444", color: "#ef4444", padding: "2px 10px", fontSize: 11, cursor: "pointer", borderRadius: 2, letterSpacing: 1 }}>
              DISCONNECT
            </button>
          )}
        </div>
      </header>

      {/* Tabs */}
      <nav style={{ display: "flex", borderBottom: "1px solid #222", background: "#141414" }}>
        {[["connect","01  CONNECT"], ["receipt","02  RECEIPT"], ["log","03  LOG"]].map(([t, label]) => (
          <button key={t} onClick={() => setTab(t)} style={{
            background: tab === t ? "#1f1f1f" : "transparent",
            border: "none", borderBottom: tab === t ? "2px solid #fff" : "2px solid transparent",
            color: tab === t ? "#fff" : "#555", padding: "12px 24px", cursor: "pointer",
            fontSize: 11, letterSpacing: 2, fontFamily: "inherit", textTransform: "uppercase"
          }}>{label}</button>
        ))}
      </nav>

      <div style={{ maxWidth: 780, margin: "0 auto", padding: "32px 24px" }}>

        {/* ── CONNECT TAB ──────────────────────────────────────────── */}
        {tab === "connect" && (
          <div>
            <SectionLabel>Connection Type</SectionLabel>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8, marginBottom: 28 }}>
              {[
                ["usb",       "USB",       "WebUSB API",     support.usb],
                ["serial",    "SERIAL",    "Web Serial API", support.serial],
                ["bluetooth", "BLUETOOTH", "WebBluetooth",   support.bluetooth],
                ["network",   "NETWORK",   "TCP / IP",       true],
              ].map(([val, label, sub, ok]) => (
                <button key={val} onClick={() => setConnType(val)} style={{
                  background: connType === val ? "#fff" : "#1a1a1a",
                  border: "1px solid " + (connType === val ? "#fff" : "#2a2a2a"),
                  color: connType === val ? "#000" : (ok ? "#e5e5e5" : "#444"),
                  padding: "14px 8px", cursor: ok ? "pointer" : "not-allowed",
                  borderRadius: 3, fontFamily: "inherit", textAlign: "center"
                }}>
                  <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 2 }}>{label}</div>
                  <div style={{ fontSize: 10, marginTop: 4, opacity: 0.6 }}>{sub}</div>
                  {!ok && <div style={{ fontSize: 9, color: "#ef4444", marginTop: 4 }}>NOT SUPPORTED</div>}
                </button>
              ))}
            </div>

            {connType === "network" && (
              <div style={{ display: "flex", gap: 12, marginBottom: 20 }}>
                <div style={{ flex: 1 }}>
                  <FieldLabel>IP Address</FieldLabel>
                  <Input value={networkHost} onChange={e => setNetworkHost(e.target.value)} placeholder="192.168.1.100" />
                </div>
                <div style={{ width: 100 }}>
                  <FieldLabel>Port</FieldLabel>
                  <Input value={networkPort} onChange={e => setNetworkPort(e.target.value)} placeholder="9100" />
                </div>
              </div>
            )}

            <InfoBox type={connType} support={support} />

            <button
              onClick={handleConnect}
              disabled={connState === CONN_CONNECTING || connState === CONN_CONNECTED || (!support[connType] && connType !== "network")}
              style={{
                marginTop: 24, background: connState === CONN_CONNECTED ? "#10b981" : "#fff",
                color: "#000", border: "none", padding: "14px 32px", fontSize: 12,
                fontFamily: "inherit", letterSpacing: 3, fontWeight: 700, cursor: "pointer",
                borderRadius: 2, opacity: connState === CONN_CONNECTING ? 0.6 : 1, width: "100%"
              }}
            >
              {connState === CONN_CONNECTING ? "CONNECTING…" : connState === CONN_CONNECTED ? "✓ CONNECTED" : "CONNECT TO PRINTER"}
            </button>
          </div>
        )}

        {/* ── RECEIPT TAB ──────────────────────────────────────────── */}
        {tab === "receipt" && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 260px", gap: 24 }}>
            <div>
              <SectionLabel>Store Info</SectionLabel>
              <div style={{ display: "flex", gap: 12, marginBottom: 20 }}>
                <div style={{ flex: 1 }}>
                  <FieldLabel>Store Name</FieldLabel>
                  <Input value={storeName} onChange={e => setStoreName(e.target.value)} />
                </div>
                <div style={{ flex: 1 }}>
                  <FieldLabel>Cashier</FieldLabel>
                  <Input value={cashierName} onChange={e => setCashierName(e.target.value)} />
                </div>
              </div>

              <SectionLabel>Cart Items</SectionLabel>
              <div style={{ marginBottom: 8 }}>
                {items.map(it => (
                  <div key={it.id} style={{ display: "flex", gap: 8, marginBottom: 8, alignItems: "center" }}>
                    <Input value={it.name}  onChange={e => updateItem(it.id, "name",  e.target.value)} style={{ flex: 2 }} />
                    <Input value={it.qty}   onChange={e => updateItem(it.id, "qty",   e.target.value)} style={{ width: 52 }} type="number" min="1" />
                    <Input value={it.price} onChange={e => updateItem(it.id, "price", e.target.value)} style={{ width: 72 }} type="number" min="0" step="0.01" />
                    <button onClick={() => removeItem(it.id)} style={{ background: "transparent", border: "1px solid #3a3a3a", color: "#ef4444", width: 32, height: 36, cursor: "pointer", fontSize: 14, borderRadius: 2 }}>×</button>
                  </div>
                ))}
                <button onClick={addItem} style={{ background: "transparent", border: "1px dashed #333", color: "#888", padding: "8px 16px", cursor: "pointer", fontFamily: "inherit", fontSize: 11, letterSpacing: 2, width: "100%", borderRadius: 2 }}>+ ADD ITEM</button>
              </div>

              <div style={{ marginTop: 20 }}>
                <FieldLabel>Payment Method</FieldLabel>
                <div style={{ display: "flex", gap: 8 }}>
                  {["Cash","Card","Contactless"].map(p => (
                    <button key={p} onClick={() => setPayment(p)} style={{ flex: 1, background: payment === p ? "#fff" : "transparent", color: payment === p ? "#000" : "#888", border: "1px solid " + (payment === p ? "#fff" : "#333"), padding: "8px 0", fontFamily: "inherit", fontSize: 11, letterSpacing: 2, cursor: "pointer", borderRadius: 2 }}>{p.toUpperCase()}</button>
                  ))}
                </div>
              </div>
            </div>

            {/* Receipt Preview */}
            <div>
              <SectionLabel>Preview</SectionLabel>
              <div style={{ background: "#fff", color: "#000", padding: "16px 12px", fontFamily: "'Courier New', monospace", fontSize: 11, lineHeight: 1.6, borderRadius: 2, userSelect: "none" }}>
                <div style={{ textAlign: "center", fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{storeName}</div>
                <div style={{ borderTop: "1px dashed #ccc", margin: "6px 0" }} />
                <div style={{ fontSize: 10, textAlign: "center", color: "#555", marginBottom: 4 }}>Cashier: {cashierName}</div>
                <div style={{ borderTop: "1px dashed #ccc", margin: "6px 0" }} />
                {items.map(it => (
                  <div key={it.id} style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>{it.qty}x {it.name.slice(0, 14)}</span>
                    <span>${(it.qty * it.price).toFixed(2)}</span>
                  </div>
                ))}
                <div style={{ borderTop: "1px dashed #ccc", margin: "6px 0" }} />
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Subtotal</span><span>${subtotal.toFixed(2)}</span></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Tax 8%</span><span>${tax.toFixed(2)}</span></div>
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 13, marginTop: 4 }}><span>TOTAL</span><span>${total.toFixed(2)}</span></div>
                <div style={{ borderTop: "1px dashed #ccc", margin: "6px 0" }} />
                <div style={{ textAlign: "center", fontSize: 10, color: "#777" }}>Thank you!</div>
              </div>

              <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <button onClick={() => handlePrint(false)} disabled={printing || connState !== CONN_CONNECTED}
                  style={{ background: connState === CONN_CONNECTED ? "#fff" : "#1a1a1a", color: connState === CONN_CONNECTED ? "#000" : "#444", border: "none", padding: "12px 0", fontFamily: "inherit", fontSize: 11, letterSpacing: 3, cursor: connState === CONN_CONNECTED ? "pointer" : "not-allowed", borderRadius: 2, fontWeight: 700 }}>
                  {printing ? "PRINTING…" : "PRINT RECEIPT"}
                </button>
                <button onClick={() => handlePrint(true)} disabled={printing || connState !== CONN_CONNECTED}
                  style={{ background: "transparent", color: connState === CONN_CONNECTED ? "#10b981" : "#333", border: "1px solid " + (connState === CONN_CONNECTED ? "#10b981" : "#333"), padding: "12px 0", fontFamily: "inherit", fontSize: 11, letterSpacing: 2, cursor: connState === CONN_CONNECTED ? "pointer" : "not-allowed", borderRadius: 2 }}>
                  PRINT + OPEN DRAWER
                </button>
                {connState !== CONN_CONNECTED && <div style={{ fontSize: 10, color: "#555", textAlign: "center", letterSpacing: 1 }}>← CONNECT A PRINTER FIRST</div>}
                {lastPrintOk === true  && <div style={{ fontSize: 10, color: "#10b981", textAlign: "center" }}>✓ Last print succeeded</div>}
                {lastPrintOk === false && <div style={{ fontSize: 10, color: "#ef4444", textAlign: "center" }}>✗ Last print failed — check log</div>}
              </div>
            </div>
          </div>
        )}

        {/* ── LOG TAB ──────────────────────────────────────────────── */}
        {tab === "log" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <SectionLabel style={{ margin: 0 }}>Event Log</SectionLabel>
              <button onClick={() => setLogs([])} style={{ background: "transparent", border: "1px solid #333", color: "#555", padding: "4px 12px", fontFamily: "inherit", fontSize: 10, letterSpacing: 2, cursor: "pointer", borderRadius: 2 }}>CLEAR</button>
            </div>
            <div style={{ background: "#0a0a0a", border: "1px solid #1e1e1e", borderRadius: 3, padding: "12px 16px", height: 420, overflowY: "auto", fontFamily: "'Courier New', monospace", fontSize: 11, lineHeight: 1.8 }}>
              {logs.length === 0 && <span style={{ color: "#333" }}>No events yet.</span>}
              {logs.map((l, i) => (
                <div key={i} style={{ color: l.type === "error" ? "#ef4444" : l.type === "success" ? "#10b981" : l.type === "warn" ? "#f59e0b" : "#9ca3af" }}>
                  <span style={{ color: "#3a3a3a", marginRight: 12 }}>{l.ts}</span>{l.msg}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <footer style={{ textAlign: "center", padding: "24px 0", fontSize: 10, color: "#2a2a2a", letterSpacing: 2, textTransform: "uppercase" }}>
        Requires HTTPS · Chrome/Edge 89+ · WebUSB / Web Serial / WebBluetooth
      </footer>
    </div>
  );
}

// ─── Small helpers ───────────────────────────────────────────────────────────
function SectionLabel({ children, style }) {
  return <div style={{ fontSize: 10, letterSpacing: 3, color: "#555", textTransform: "uppercase", marginBottom: 12, ...style }}>{children}</div>;
}
function FieldLabel({ children }) {
  return <div style={{ fontSize: 10, letterSpacing: 2, color: "#555", textTransform: "uppercase", marginBottom: 4 }}>{children}</div>;
}
function Input({ style, ...props }) {
  return (
    <input {...props} style={{
      background: "#1a1a1a", border: "1px solid #2a2a2a", color: "#e5e5e5",
      padding: "8px 10px", fontFamily: "'Courier New', monospace", fontSize: 12,
      borderRadius: 2, outline: "none", width: "100%", boxSizing: "border-box", ...style
    }} />
  );
}
function InfoBox({ type, support }) {
  const info = {
    usb: {
      ok: support.usb,
      lines: [
        "Connects to USB receipt printers via the WebUSB API.",
        "• Requires a user-gesture to trigger the device picker.",
        "• Windows: may need Zadig driver to expose USB directly.",
        "• Compatible: Epson TM series, Star TSP series, etc.",
      ]
    },
    serial: {
      ok: support.serial,
      lines: [
        "Opens a virtual COM / USB-serial port (Web Serial API).",
        "• Experimental in some browsers — enable in chrome://flags.",
        "• Baud rate: 9600 (configurable for your printer).",
        "• Compatible: printers with RS-232 or USB-serial adapters.",
      ]
    },
    bluetooth: {
      ok: support.bluetooth,
      lines: [
        "Pairs with BLE receipt printers via WebBluetooth.",
        "• Uses the standard BLE UART service (0x18F0 / 0x2AF1).",
        "• Requires user gesture; pairing dialog appears in browser.",
        "• Compatible: Star SM-L series, Epson TM-P series.",
      ]
    },
    network: {
      ok: true,
      lines: [
        "Sends ESC/POS over TCP to an Ethernet/Wi-Fi printer.",
        "• Browser JS cannot open raw TCP sockets — use a WebSocket→TCP bridge (e.g. ws-tcp-bridge) in production.",
        "• Default port: 9100 (standard for POS printers).",
        "• Compatible: any networked Epson / Star printer.",
      ]
    }
  };
  const d = info[type];
  return (
    <div style={{ background: "#111", border: "1px solid " + (d.ok ? "#1e3a2a" : "#3a1e1e"), borderRadius: 3, padding: "14px 16px" }}>
      {d.lines.map((l, i) => (
        <div key={i} style={{ fontSize: 11, lineHeight: 1.8, color: i === 0 ? "#e5e5e5" : "#666" }}>{l}</div>
      ))}
      {!d.ok && <div style={{ marginTop: 8, fontSize: 10, color: "#ef4444", letterSpacing: 1 }}>✗ API NOT AVAILABLE IN THIS BROWSER</div>}
    </div>
  );
}
