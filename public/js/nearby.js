/**
 * Nearby Device Discovery, Request + 4-Digit PIN Verification, and 1-to-1 Lock Client.
 * - 'http' mode (Vercel): polls /api/nearby (grouped by same Wi-Fi/Hotspot public IP hash)
 * - 'ws' mode (local Node server): sends/receives presence & pair-* messages over /ws
 * - 'bluetooth' tab: integrates with Android native Bluetooth bridge when inside APK
 */
export class NearbyDiscoveryClient {
  constructor({
    signaling,
    clientId,
    deviceName,
    deviceKind,
    onDevicesChange,
    onIncomingRequest,
    onOutgoingRequest,
    onPairApproved,
    onPinError,
    onRequestClosed,
    onBluetoothDevices,
    onError,
  }) {
    this.signaling = signaling;
    this.clientId = clientId;
    this.deviceName = deviceName || 'Peer Device';
    this.deviceKind = deviceKind === 'mobile' ? 'mobile' : 'desktop';

    this.onDevicesChange = onDevicesChange;
    this.onIncomingRequest = onIncomingRequest;
    this.onOutgoingRequest = onOutgoingRequest;
    this.onPairApproved = onPairApproved;
    this.onPinError = onPinError;
    this.onRequestClosed = onRequestClosed;
    this.onBluetoothDevices = onBluetoothDevices;
    this.onError = onError;

    this.mode = 'wifi'; // 'wifi' | 'hotspot' | 'bluetooth'
    this.busy = false;
    this.pairedWith = '';
    this.running = false;
    this.pollTimer = null;
    this.devices = [];
    this.bluetoothDevices = [];
    this.activeOutgoing = null;
    this.activeIncoming = null;
    this.lastHandledAcceptedId = '';
    this.lastHandledDeclinedId = '';

    // Register native Android bonded Bluetooth callback
    if (typeof window !== 'undefined') {
      window.__onAndroidBluetoothDevices = (jsonStr) => {
        try {
          const parsed = JSON.parse(jsonStr);
          this.bluetoothDevices = Array.isArray(parsed) ? parsed : [];
        } catch {
          this.bluetoothDevices = [];
        }
        this.onBluetoothDevices?.(this.bluetoothDevices, this.getBluetoothStatus());
      };
    }
  }

  getApiEndpoint() {
    const base = this.signaling.baseUrl ? this.signaling.baseUrl.replace(/\/+$/, '') : '';
    return base ? `${base}/api/nearby` : '/api/nearby';
  }

  start() {
    this.running = true;
    clearTimeout(this.pollTimer);

    if (this.signaling.mode === 'ws') {
      this.sendWsPresence();
      return;
    }

    this.pollOnce();
  }

  stop() {
    this.running = false;
    clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  refreshNow() {
    if (this.mode === 'bluetooth') {
      this.scanBluetooth();
      return;
    }
    if (this.signaling.mode === 'ws') {
      this.sendWsPresence();
      return;
    }
    clearTimeout(this.pollTimer);
    this.pollOnce();
  }

  setMode(mode) {
    if (mode !== 'wifi' && mode !== 'hotspot' && mode !== 'bluetooth') return;
    this.mode = mode;
    if (mode === 'bluetooth') {
      this.scanBluetooth();
    }
    if (this.running) {
      this.refreshNow();
    }
  }

  setDeviceName(name) {
    const cleaned = String(name || '').trim().slice(0, 40);
    if (!cleaned) return;
    this.deviceName = cleaned;
    if (this.running) {
      this.refreshNow();
    }
  }

  setBusy(busy, pairedWith = '') {
    this.busy = Boolean(busy);
    this.pairedWith = this.busy ? String(pairedWith || '') : '';
    if (this.busy) {
      this.activeOutgoing = null;
      this.activeIncoming = null;
    }
    if (this.running && this.signaling.mode === 'http') {
      clearTimeout(this.pollTimer);
      this.pollOnce();
    }
  }

  async notifyDisconnect(peerId = '') {
    const targetPeer = String(peerId || this.pairedWith || '');
    this.busy = false;
    this.pairedWith = '';
    this.activeOutgoing = null;
    this.activeIncoming = null;

    if (this.signaling.mode === 'ws') {
      this.sendWsPresence();
      return;
    }

    try {
      await fetch(this.getApiEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unpair',
          clientId: this.clientId,
          peerId: targetPeer,
        }),
        cache: 'no-store',
      });
    } catch {
      // Ignore transient network error
    }

    if (this.running) {
      clearTimeout(this.pollTimer);
      this.pollOnce();
    }
  }

  sendWsPresence() {
    if (this.signaling.mode !== 'ws') return;
    this.signaling.send({
      type: 'presence',
      clientId: this.clientId,
      deviceName: this.deviceName,
      deviceKind: this.deviceKind,
      mode: this.mode,
    });
  }

  async pollOnce() {
    if (!this.running || this.signaling.mode !== 'http') return;

    try {
      const qs = new URLSearchParams({
        clientId: this.clientId,
        deviceName: this.deviceName,
        deviceKind: this.deviceKind,
        mode: this.mode,
        busy: this.busy ? '1' : '0',
        pairedWith: this.pairedWith,
      });
      const res = await fetch(`${this.getApiEndpoint()}?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) {
          this.devices = Array.isArray(data.devices) ? data.devices : [];
          this.onDevicesChange?.(this.devices, data.networkTag || '');

          // Handle incoming request (enforce 1-to-1 lock: ignore if already busy)
          const inc = data.incomingRequest || null;
          if (!this.busy && inc && inc.requestId) {
            if (!this.activeIncoming || this.activeIncoming.requestId !== inc.requestId) {
              this.activeIncoming = inc;
              this.onIncomingRequest?.(inc);
            }
          } else if (this.activeIncoming) {
            const oldId = this.activeIncoming.requestId;
            this.activeIncoming = null;
            this.onRequestClosed?.({ direction: 'incoming', requestId: oldId });
          }

          // Handle outgoing request status transitions
          const out = data.outgoingRequest || null;
          if (out && out.requestId) {
            if (out.status === 'accepted' && out.roomCode && out.requestId !== this.lastHandledAcceptedId) {
              this.lastHandledAcceptedId = out.requestId;
              this.activeOutgoing = null;
              this.onRequestClosed?.({ direction: 'outgoing', requestId: out.requestId });
              this.onPairApproved?.({
                requestId: out.requestId,
                roomCode: out.roomCode,
                role: 'initiator',
                peerId: out.toId,
                peerName: out.toName,
              });
            } else if (out.status === 'declined' && out.requestId !== this.lastHandledDeclinedId) {
              this.lastHandledDeclinedId = out.requestId;
              this.activeOutgoing = null;
              this.onRequestClosed?.({ direction: 'outgoing', requestId: out.requestId });
              this.onError?.(`${out.toName || 'Device'} declined your pairing request.`);
            } else if (out.status === 'pending') {
              this.activeOutgoing = out;
            }
          } else if (this.activeOutgoing) {
            const oldId = this.activeOutgoing.requestId;
            this.activeOutgoing = null;
            this.onRequestClosed?.({ direction: 'outgoing', requestId: oldId });
          }
        }
      }
    } catch {
      // Retry on next poll
    }

    if (this.running && this.signaling.mode === 'http') {
      const delay = this.busy ? 6000 : 2200;
      this.pollTimer = setTimeout(() => this.pollOnce(), delay);
    }
  }

  handleWsMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return false;

    switch (msg.type) {
      case 'nearby-devices':
        this.devices = Array.isArray(msg.devices) ? msg.devices : [];
        this.onDevicesChange?.(this.devices, 'LAN');
        return true;

      case 'pair-request-sent':
        this.activeOutgoing = msg;
        this.onOutgoingRequest?.(msg);
        return true;

      case 'pair-request-incoming':
        if (this.busy) {
          this.signaling.send({ type: 'pair-decline', requestId: msg.requestId });
          return true;
        }
        this.activeIncoming = msg;
        this.onIncomingRequest?.(msg);
        return true;

      case 'pair-approved':
        this.activeOutgoing = null;
        this.activeIncoming = null;
        this.onRequestClosed?.({ direction: 'all', requestId: msg.requestId });
        this.onPairApproved?.(msg);
        return true;

      case 'pair-pin-error':
        this.onPinError?.(msg.message || 'Incorrect PIN.');
        return true;

      case 'pair-declined':
        this.activeOutgoing = null;
        this.onRequestClosed?.({ direction: 'outgoing', requestId: msg.requestId });
        this.onError?.(`${msg.byName || 'Device'} declined your pairing request.`);
        return true;

      case 'pair-cancelled':
        this.activeIncoming = null;
        this.onRequestClosed?.({ direction: 'incoming', requestId: msg.requestId });
        return true;

      case 'pair-error':
        this.onError?.(msg.message || 'Unable to send pairing request.');
        return true;

      default:
        return false;
    }
  }

  async requestPair(targetClientId) {
    if (this.busy) {
      this.onError?.('Already connected to a device. Disconnect first (1 device at a time).');
      return;
    }

    if (this.signaling.mode === 'ws') {
      this.signaling.send({
        type: 'pair-request',
        clientId: this.clientId,
        deviceName: this.deviceName,
        deviceKind: this.deviceKind,
        toId: targetClientId,
      });
      return;
    }

    try {
      const res = await fetch(this.getApiEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'request',
          clientId: this.clientId,
          deviceName: this.deviceName,
          deviceKind: this.deviceKind,
          toId: targetClientId,
        }),
        cache: 'no-store',
      });
      const data = await res.json();
      if (!data.ok) {
        this.onError?.(data.message || 'Unable to send pairing request.');
        return;
      }
      this.activeOutgoing = data;
      this.onOutgoingRequest?.(data);
    } catch {
      this.onError?.('Network error sending pairing request.');
    }
  }

  async verifyPin(requestId, pin) {
    const cleanPin = String(pin || '').replace(/\D/g, '').slice(0, 4);
    if (cleanPin.length !== 4) {
      this.onPinError?.('Enter the 4-digit PIN.');
      return;
    }

    if (this.signaling.mode === 'ws') {
      this.signaling.send({
        type: 'pair-verify-pin',
        requestId,
        pin: cleanPin,
      });
      return;
    }

    try {
      const res = await fetch(this.getApiEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'verify-pin',
          clientId: this.clientId,
          requestId,
          pin: cleanPin,
        }),
        cache: 'no-store',
      });
      const data = await res.json();
      if (!data.ok) {
        this.onPinError?.(data.message || 'Incorrect PIN.');
        return;
      }
      this.activeIncoming = null;
      this.onRequestClosed?.({ direction: 'incoming', requestId });
      this.onPairApproved?.({
        requestId,
        roomCode: data.roomCode,
        role: 'responder',
        peerId: data.peerId,
        peerName: data.peerName,
      });
    } catch {
      this.onPinError?.('Network error verifying PIN.');
    }
  }

  async declineRequest(requestId) {
    this.activeIncoming = null;
    this.onRequestClosed?.({ direction: 'incoming', requestId });

    if (this.signaling.mode === 'ws') {
      this.signaling.send({ type: 'pair-decline', requestId });
      return;
    }

    await fetch(this.getApiEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'decline', clientId: this.clientId, requestId }),
      cache: 'no-store',
    }).catch(() => {});
  }

  async cancelOutgoingRequest() {
    const requestId = this.activeOutgoing?.requestId || '';
    this.activeOutgoing = null;
    this.onRequestClosed?.({ direction: 'outgoing', requestId });

    if (this.signaling.mode === 'ws') {
      this.signaling.send({ type: 'pair-cancel', requestId });
      return;
    }

    await fetch(this.getApiEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel', clientId: this.clientId, requestId }),
      cache: 'no-store',
    }).catch(() => {});
  }

  getBluetoothStatus() {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.getBluetoothStatus === 'function') {
      try {
        return { native: true, ...JSON.parse(window.AndroidFileDragy.getBluetoothStatus()) };
      } catch {
        return { native: true, supported: false, enabled: false, permissionGranted: false };
      }
    }
    return { native: false, supported: false, enabled: false, permissionGranted: false };
  }

  scanBluetooth() {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.scanBluetoothDevices === 'function') {
      window.AndroidFileDragy.scanBluetoothDevices();
      return;
    }
    this.onBluetoothDevices?.([], this.getBluetoothStatus());
  }

  openBluetoothSettings() {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.openBluetoothSettings === 'function') {
      window.AndroidFileDragy.openBluetoothSettings();
    }
  }

  shareViaBluetooth() {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.shareFileViaBluetooth === 'function') {
      window.AndroidFileDragy.shareFileViaBluetooth();
    }
  }
}
