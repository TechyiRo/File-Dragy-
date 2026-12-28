# FileDragy

**Zero-Storage Peer-to-Peer (P2P) File Transfer Web Application**

FileDragy lets you drag and drop files directly between a desktop browser and a mobile browser over WebRTC DataChannels (DTLS encrypted) without ever uploading or storing a single byte on a server or cloud.

## Architecture

- **Zero Server Storage:** The Node.js + Express + `ws` server only relays small JSON signaling payloads (room pairing, SDP offers/answers, ICE candidates) and strictly rejects binary frames.
- **Instant Pairing:** 6-character unambiguous room codes + scannable QR codes (automatically embedded with your machine's local Wi-Fi IPv4 address when running locally).
- **Large File Streaming:** Files are read lazily from disk via `File.prototype.slice()`, streamed in **16 KB (`16384` bytes)** `ArrayBuffer` chunks preceded by a JSON metadata header (`fileName`, `fileSize`, `mimeType`), with `RTCDataChannel.bufferedAmount` backpressure control (`512 KB` high-water / `128 KB` low-water).
- **Instant Cleanup:** Once all chunks arrive, the receiver automatically triggers a file download and immediately clears all chunk buffers and revokes the temporary `Blob` URL from memory.

## Folder Structure

```text
FileDragy/
├── package.json
├── server.js                  # Express static server + WebSocket signaling server
├── public/
│   ├── index.html             # Responsive mobile-first & desktop dark-mode UI
│   ├── css/
│   │   └── styles.css         # Modern dark-mode styling & responsive layout
│   └── js/
│       ├── app.js             # UI controller, QR rendering, drag-and-drop, prompts
│       ├── signaling.js       # Auto-reconnecting WebSocket signaling client
│       ├── webrtc.js          # WebRTC DataChannel, 16 KB chunking & backpressure
│       └── utils.js           # Formatting, room codes, clipboard fallback
└── tests/
    └── signaling.test.js      # Automated signaling & zero-storage tests
```

## Quick Start (Local Wi-Fi Desktop + Mobile)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the server:
   ```bash
   npm start
   ```
3. Open `http://localhost:3000` on your desktop browser.
4. Ensure your mobile phone is on the **same Wi-Fi network** as your desktop, then scan the QR code shown on screen (or open `http://<YOUR_LAN_IP>:3000` and enter the 6-character room code).
5. Drag and drop any file on desktop (or tap **Tap to Select Files** on mobile) to stream directly peer-to-peer!

> **Windows Firewall Note:** If your mobile phone cannot load `http://<YOUR_LAN_IP>:3000`, allow Node.js / port `3000` through Windows Defender Firewall for Private networks.

## Run Tests

```bash
npm test
```
# File-Dragy-
