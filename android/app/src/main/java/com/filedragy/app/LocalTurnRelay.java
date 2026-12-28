package com.filedragy.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Embedded zero-dependency, zero-storage RFC 5389/5766 Local STUN+TURN relay
 * running inside the FileDragy Android APK (TCP + UDP).
 *
 * Allows Chrome/Web on https://filedragy.vercel.app and the Android app to
 * establish DTLS-encrypted WebRTC DataChannels over Mobile Hotspot or Wi-Fi
 * with zero cloud relay, zero root, and instant in-process peer forwarding.
 */
public class LocalTurnRelay {

    private static final int STUN_MAGIC_COOKIE = 0x2112A442;
    private static final String REALM = "filedragy.local";
    private static final int DEFAULT_LIFETIME_SEC = 600;
    private static final int MAX_LIFETIME_SEC = 3600;
    private static final int MAX_TCP_BUF = 2 * 1024 * 1024;
    private static final int UDP_BUF_SIZE = 2 * 1024 * 1024;

    // STUN / TURN Message Types
    private static final int MSG_BINDING_REQUEST = 0x0001;
    private static final int MSG_BINDING_SUCCESS = 0x0101;
    private static final int MSG_ALLOCATE_REQUEST = 0x0003;
    private static final int MSG_ALLOCATE_SUCCESS = 0x0103;
    private static final int MSG_ALLOCATE_ERROR = 0x0113;
    private static final int MSG_REFRESH_REQUEST = 0x0004;
    private static final int MSG_REFRESH_SUCCESS = 0x0104;
    private static final int MSG_REFRESH_ERROR = 0x0114;
    private static final int MSG_CREATE_PERMISSION_REQUEST = 0x0008;
    private static final int MSG_CREATE_PERMISSION_SUCCESS = 0x0108;
    private static final int MSG_CREATE_PERMISSION_ERROR = 0x0118;
    private static final int MSG_CHANNEL_BIND_REQUEST = 0x0009;
    private static final int MSG_CHANNEL_BIND_SUCCESS = 0x0109;
    private static final int MSG_CHANNEL_BIND_ERROR = 0x0119;
    private static final int MSG_SEND_INDICATION = 0x0016;
    private static final int MSG_DATA_INDICATION = 0x0017;

    // STUN / TURN Attribute Types
    private static final int ATTR_USERNAME = 0x0006;
    private static final int ATTR_MESSAGE_INTEGRITY = 0x0008;
    private static final int ATTR_ERROR_CODE = 0x0009;
    private static final int ATTR_CHANNEL_NUMBER = 0x000C;
    private static final int ATTR_LIFETIME = 0x000D;
    private static final int ATTR_XOR_PEER_ADDRESS = 0x0012;
    private static final int ATTR_DATA = 0x0013;
    private static final int ATTR_REALM = 0x0014;
    private static final int ATTR_NONCE = 0x0015;
    private static final int ATTR_XOR_RELAYED_ADDRESS = 0x0016;
    private static final int ATTR_XOR_MAPPED_ADDRESS = 0x0020;

    private final SecureRandom random = new SecureRandom();
    private final String username;
    private final String credential;
    private final String nonce;
    private final byte[] integrityKey;

    private volatile boolean running = false;
    private ServerSocket tcpServer;
    private DatagramSocket udpServer;
    private int tcpPort = 0;
    private int udpPort = 0;
    private ScheduledExecutorService cleanupExec;

    private final Map<String, Allocation> allocations = new ConcurrentHashMap<>();
    private final Map<Integer, Allocation> allocationsByPort = new ConcurrentHashMap<>();

    public LocalTurnRelay() {
        this.username = "fd_" + randomHex(4);
        this.credential = randomHex(8);
        this.nonce = randomHex(8);
        this.integrityKey = md5((username + ":" + REALM + ":" + credential).getBytes(StandardCharsets.UTF_8));
    }

    public int getTcpPort() {
        return tcpPort;
    }

    public int getUdpPort() {
        return udpPort;
    }

    public String getUsername() {
        return username;
    }

    public String getCredential() {
        return credential;
    }

    public synchronized void start() throws IOException {
        if (running) return;
        running = true;

        tcpServer = new ServerSocket();
        tcpServer.setReuseAddress(true);
        tcpServer.bind(new InetSocketAddress("0.0.0.0", 0), 32);
        tcpPort = tcpServer.getLocalPort();

        udpServer = new DatagramSocket(null);
        udpServer.setReuseAddress(true);
        try {
            udpServer.setReceiveBufferSize(UDP_BUF_SIZE);
            udpServer.setSendBufferSize(UDP_BUF_SIZE);
        } catch (SocketException ignored) {
        }
        udpServer.bind(new InetSocketAddress("0.0.0.0", 0));
        udpPort = udpServer.getLocalPort();

        Thread acceptThread = new Thread(this::acceptTcpLoop, "FD-TurnTcpAccept");
        acceptThread.setDaemon(true);
        acceptThread.start();

        Thread udpThread = new Thread(this::readUdpLoop, "FD-TurnUdpRead");
        udpThread.setDaemon(true);
        udpThread.start();

        cleanupExec = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "FD-TurnCleanup");
            t.setDaemon(true);
            return t;
        });
        cleanupExec.scheduleAtFixedRate(this::pruneExpiredAllocations, 15, 15, TimeUnit.SECONDS);
    }

    public synchronized void stop() {
        running = false;
        if (cleanupExec != null) {
            cleanupExec.shutdownNow();
            cleanupExec = null;
        }
        for (Allocation alloc : new ArrayList<>(allocations.values())) {
            removeAllocation(alloc);
        }
        allocations.clear();
        allocationsByPort.clear();
        try {
            if (tcpServer != null) tcpServer.close();
        } catch (IOException ignored) {
        }
        if (udpServer != null) {
            udpServer.close();
        }
        tcpServer = null;
        udpServer = null;
    }

    /**
     * Returns JSON iceServer config with private RFC1918 LAN/Hotspot IPs only
     * (cellular rmnet/ccmni/tun interfaces are excluded).
     */
    public String getIceServerConfigJson() {
        if (!running || tcpPort <= 0) return "";
        List<String> ips = getPrivateLanIps();
        if (ips.isEmpty()) return "";

        List<String> urls = new ArrayList<>();
        int limit = Math.min(2, ips.size());
        for (int i = 0; i < limit; i++) {
            String ip = ips.get(i);
            urls.add("turn:" + ip + ":" + tcpPort + "?transport=tcp");
            if (udpPort > 0) {
                urls.add("turn:" + ip + ":" + udpPort);
            }
        }

        StringBuilder sb = new StringBuilder();
        sb.append("{\"urls\":[");
        for (int i = 0; i < urls.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('"').append(escapeJson(urls.get(i))).append('"');
        }
        sb.append("],\"username\":\"").append(escapeJson(username))
          .append("\",\"credential\":\"").append(escapeJson(credential))
          .append("\"}");
        return sb.toString();
    }

    /**
     * Returns JSON iceServer config for the Android WebView itself, prioritizing
     * 127.0.0.1 loopback so Android cellular fwmark policy routing never blocks
     * local WebView -> LocalTurnRelay allocations when Mobile Data + Hotspot are both on.
     */
    public String getLocalSelfTurnConfigJson() {
        if (!running || tcpPort <= 0) return "";
        List<String> urls = new ArrayList<>();
        urls.add("turn:127.0.0.1:" + tcpPort + "?transport=tcp");
        if (udpPort > 0) {
            urls.add("turn:127.0.0.1:" + udpPort);
        }
        List<String> ips = getPrivateLanIps();
        if (!ips.isEmpty()) {
            String primary = ips.get(0);
            urls.add("turn:" + primary + ":" + tcpPort + "?transport=tcp");
            if (udpPort > 0) {
                urls.add("turn:" + primary + ":" + udpPort);
            }
        }

        StringBuilder sb = new StringBuilder();
        sb.append("{\"urls\":[");
        for (int i = 0; i < urls.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('"').append(escapeJson(urls.get(i))).append('"');
        }
        sb.append("],\"username\":\"").append(escapeJson(username))
          .append("\",\"credential\":\"").append(escapeJson(credential))
          .append("\"}");
        return sb.toString();
    }

    private List<String> getPrivateLanIps() {
        List<IpCandidate> found = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName() == null ? "" : nif.getName().toLowerCase(Locale.US);
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("pdp")
                        || name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("dummy")
                        || name.startsWith("v4-") || name.equals("lo")) {
                    continue;
                }
                int priority = 50;
                if (name.startsWith("ap") || name.startsWith("swlan") || name.contains("softap") || name.contains("hotspot")) {
                    priority = 10;
                } else if (name.startsWith("wlan") || name.startsWith("eth")) {
                    priority = 20;
                }

                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (isPrivateIpv4(ip)) {
                        found.add(new IpCandidate(ip, priority));
                    }
                }
            }
        } catch (SocketException ignored) {
        }
        Collections.sort(found, Comparator.comparingInt(a -> a.priority));
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (IpCandidate c : found) {
            if (seen.add(c.ip)) out.add(c.ip);
        }
        return out;
    }

    private static boolean isPrivateIpv4(String ip) {
        if (ip == null) return false;
        if (ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
        if (ip.startsWith("172.")) {
            String[] parts = ip.split("\\.");
            if (parts.length == 4) {
                try {
                    int second = Integer.parseInt(parts[1]);
                    return second >= 16 && second <= 31;
                } catch (NumberFormatException ignored) {
                }
            }
        }
        return false;
    }

    private void acceptTcpLoop() {
        while (running && tcpServer != null && !tcpServer.isClosed()) {
            try {
                Socket clientSocket = tcpServer.accept();
                clientSocket.setTcpNoDelay(true);
                try {
                    clientSocket.setReceiveBufferSize(UDP_BUF_SIZE);
                    clientSocket.setSendBufferSize(UDP_BUF_SIZE);
                } catch (SocketException ignored) {
                }
                Thread t = new Thread(() -> handleTcpClient(clientSocket), "FD-TurnTcpClient");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleTcpClient(Socket socket) {
        String remoteIp = normalizeIp(socket.getInetAddress());
        int remotePort = socket.getPort();
        String localIp = normalizeIp(socket.getLocalAddress());
        String clientKey = "tcp:" + remoteIp + ":" + remotePort;
        ClientEndpoint endpoint = new ClientEndpoint(clientKey, remoteIp, remotePort, localIp, socket, null);

        byte[] buffer = new byte[65536];
        int buffered = 0;

        try {
            InputStream in = socket.getInputStream();
            byte[] readTmp = new byte[32768];
            while (running && !socket.isClosed()) {
                int n = in.read(readTmp);
                if (n < 0) break;
                if (n == 0) continue;

                if (buffered + n > MAX_TCP_BUF) {
                    break;
                }
                if (buffered + n > buffer.length) {
                    int newCap = Math.min(MAX_TCP_BUF, Math.max(buffer.length * 2, buffered + n));
                    buffer = Arrays.copyOf(buffer, newCap);
                }
                System.arraycopy(readTmp, 0, buffer, buffered, n);
                buffered += n;

                int offset = 0;
                while (buffered - offset >= 4) {
                    int first = buffer[offset] & 0xFF;
                    if ((first & 0xC0) == 0x40) {
                        // ChannelData frame (RFC 5766 §11.5: 4-byte padded on TCP)
                        int chanNum = readU16(buffer, offset);
                        int dataLen = readU16(buffer, offset + 2);
                        int frameLen = 4 + dataLen + pad4(dataLen);
                        if (buffered - offset < frameLen) break;
                        byte[] payload = Arrays.copyOfRange(buffer, offset + 4, offset + 4 + dataLen);
                        handleChannelData(endpoint, chanNum, payload);
                        offset += frameLen;
                    } else if ((first & 0xC0) == 0x00) {
                        // STUN/TURN message
                        if (buffered - offset < 20) break;
                        int msgLen = readU16(buffer, offset + 2);
                        int totalLen = 20 + msgLen;
                        if (buffered - offset < totalLen) break;
                        byte[] packet = Arrays.copyOfRange(buffer, offset, offset + totalLen);
                        handleStunPacket(endpoint, packet);
                        offset += totalLen;
                    } else {
                        // Invalid framing — close cleanly
                        offset = buffered;
                        socket.close();
                        break;
                    }
                }

                if (offset > 0) {
                    int remaining = buffered - offset;
                    if (remaining > 0) {
                        System.arraycopy(buffer, offset, buffer, 0, remaining);
                    }
                    buffered = remaining;
                }
            }
        } catch (IOException ignored) {
        } finally {
            Allocation alloc = allocations.get(clientKey);
            if (alloc != null) {
                removeAllocation(alloc);
            }
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void readUdpLoop() {
        byte[] recvBuf = new byte[65536];
        while (running && udpServer != null && !udpServer.isClosed()) {
            try {
                DatagramPacket pkt = new DatagramPacket(recvBuf, recvBuf.length);
                udpServer.receive(pkt);
                byte[] data = Arrays.copyOfRange(pkt.getData(), pkt.getOffset(), pkt.getOffset() + pkt.getLength());
                String remoteIp = normalizeIp(pkt.getAddress());
                int remotePort = pkt.getPort();
                String clientKey = "udp:" + remoteIp + ":" + remotePort;
                String localIp = getPreferredRelayIp(remoteIp);
                ClientEndpoint endpoint = new ClientEndpoint(clientKey, remoteIp, remotePort, localIp, null, udpServer);

                if (data.length >= 4 && ((data[0] & 0xC0) == 0x40)) {
                    int chanNum = readU16(data, 0);
                    int dataLen = readU16(data, 2);
                    if (data.length >= 4 + dataLen) {
                        byte[] payload = Arrays.copyOfRange(data, 4, 4 + dataLen);
                        handleChannelData(endpoint, chanNum, payload);
                    }
                } else if (data.length >= 20) {
                    handleStunPacket(endpoint, data);
                }
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleChannelData(ClientEndpoint endpoint, int chanNum, byte[] payload) {
        Allocation alloc = allocations.get(endpoint.key);
        if (alloc == null) return;
        String peerKey = alloc.channelToPeer.get(chanNum);
        if (peerKey == null) return;
        int sep = peerKey.lastIndexOf(':');
        if (sep <= 0) return;
        String peerIp = peerKey.substring(0, sep);
        int peerPort = Integer.parseInt(peerKey.substring(sep + 1));
        forwardToPeer(alloc, payload, peerIp, peerPort);
    }

    private void handleStunPacket(ClientEndpoint endpoint, byte[] packet) {
        StunMsg msg = parseStunMessage(packet);
        if (msg == null) return;

        switch (msg.type) {
            case MSG_BINDING_REQUEST: {
                List<byte[]> attrs = new ArrayList<>();
                attrs.add(encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, endpoint.remoteIp, endpoint.remotePort));
                endpoint.send(buildStunMessage(MSG_BINDING_SUCCESS, msg.txId, attrs, null));
                break;
            }

            case MSG_ALLOCATE_REQUEST: {
                if (!verifyAuth(msg)) {
                    sendUnauthorized(endpoint, MSG_ALLOCATE_ERROR, msg.txId);
                    return;
                }
                Allocation existing = allocations.get(endpoint.key);
                if (existing != null) {
                    removeAllocation(existing);
                }

                int lifetimeSec = parseLifetime(msg);
                if (lifetimeSec <= 0) lifetimeSec = DEFAULT_LIFETIME_SEC;

                try {
                    DatagramSocket relaySock = new DatagramSocket(null);
                    relaySock.setReuseAddress(true);
                    try {
                        relaySock.setReceiveBufferSize(UDP_BUF_SIZE);
                        relaySock.setSendBufferSize(UDP_BUF_SIZE);
                    } catch (SocketException ignored) {
                    }
                    relaySock.bind(new InetSocketAddress("0.0.0.0", 0));

                    String relayIp = getPreferredRelayIp(endpoint.localIp);
                    Allocation alloc = new Allocation(endpoint, relaySock, relayIp, System.currentTimeMillis() + lifetimeSec * 1000L);
                    allocations.put(endpoint.key, alloc);
                    allocationsByPort.put(alloc.relayPort, alloc);
                    startRelayUdpReader(alloc);

                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeXorAddress(ATTR_XOR_RELAYED_ADDRESS, alloc.relayIp, alloc.relayPort));
                    attrs.add(encodeXorAddress(ATTR_XOR_MAPPED_ADDRESS, endpoint.remoteIp, endpoint.remotePort));
                    attrs.add(encodeUint32Attr(ATTR_LIFETIME, lifetimeSec));
                    endpoint.send(buildStunMessage(MSG_ALLOCATE_SUCCESS, msg.txId, attrs, integrityKey));
                } catch (IOException e) {
                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeErrorCode(500, "Server Error"));
                    endpoint.send(buildStunMessage(MSG_ALLOCATE_ERROR, msg.txId, attrs, integrityKey));
                }
                break;
            }

            case MSG_REFRESH_REQUEST: {
                if (!verifyAuth(msg)) {
                    sendUnauthorized(endpoint, MSG_REFRESH_ERROR, msg.txId);
                    return;
                }
                Allocation alloc = allocations.get(endpoint.key);
                if (alloc == null) {
                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeErrorCode(437, "Allocation Mismatch"));
                    endpoint.send(buildStunMessage(MSG_REFRESH_ERROR, msg.txId, attrs, integrityKey));
                    return;
                }
                int lifetimeSec = parseLifetime(msg);
                if (lifetimeSec == 0) {
                    removeAllocation(alloc);
                } else {
                    alloc.expiresAtMs = System.currentTimeMillis() + lifetimeSec * 1000L;
                }
                List<byte[]> attrs = new ArrayList<>();
                attrs.add(encodeUint32Attr(ATTR_LIFETIME, lifetimeSec));
                endpoint.send(buildStunMessage(MSG_REFRESH_SUCCESS, msg.txId, attrs, integrityKey));
                break;
            }

            case MSG_CREATE_PERMISSION_REQUEST: {
                if (!verifyAuth(msg)) {
                    sendUnauthorized(endpoint, MSG_CREATE_PERMISSION_ERROR, msg.txId);
                    return;
                }
                Allocation alloc = allocations.get(endpoint.key);
                if (alloc == null) {
                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeErrorCode(437, "Allocation Mismatch"));
                    endpoint.send(buildStunMessage(MSG_CREATE_PERMISSION_ERROR, msg.txId, attrs, integrityKey));
                    return;
                }
                for (StunAttr attr : msg.attrs) {
                    if (attr.type == ATTR_XOR_PEER_ADDRESS) {
                        Addr peer = decodeXorAddress(attr.value);
                        if (peer != null) {
                            alloc.permissions.add(peer.ip);
                        }
                    }
                }
                endpoint.send(buildStunMessage(MSG_CREATE_PERMISSION_SUCCESS, msg.txId, Collections.emptyList(), integrityKey));
                break;
            }

            case MSG_CHANNEL_BIND_REQUEST: {
                if (!verifyAuth(msg)) {
                    sendUnauthorized(endpoint, MSG_CHANNEL_BIND_ERROR, msg.txId);
                    return;
                }
                Allocation alloc = allocations.get(endpoint.key);
                if (alloc == null) {
                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeErrorCode(437, "Allocation Mismatch"));
                    endpoint.send(buildStunMessage(MSG_CHANNEL_BIND_ERROR, msg.txId, attrs, integrityKey));
                    return;
                }
                int chanNum = -1;
                Addr peer = null;
                for (StunAttr attr : msg.attrs) {
                    if (attr.type == ATTR_CHANNEL_NUMBER && attr.value.length >= 2) {
                        chanNum = readU16(attr.value, 0);
                    } else if (attr.type == ATTR_XOR_PEER_ADDRESS) {
                        peer = decodeXorAddress(attr.value);
                    }
                }
                if (chanNum < 0x4000 || chanNum > 0x7FFF || peer == null) {
                    List<byte[]> attrs = new ArrayList<>();
                    attrs.add(encodeErrorCode(400, "Bad Request"));
                    endpoint.send(buildStunMessage(MSG_CHANNEL_BIND_ERROR, msg.txId, attrs, integrityKey));
                    return;
                }
                String peerKey = peer.ip + ":" + peer.port;
                alloc.permissions.add(peer.ip);
                alloc.channelToPeer.put(chanNum, peerKey);
                alloc.peerToChannel.put(peerKey, chanNum);
                endpoint.send(buildStunMessage(MSG_CHANNEL_BIND_SUCCESS, msg.txId, Collections.emptyList(), integrityKey));
                break;
            }

            case MSG_SEND_INDICATION: {
                Allocation alloc = allocations.get(endpoint.key);
                if (alloc == null) return;
                Addr peer = null;
                byte[] data = null;
                for (StunAttr attr : msg.attrs) {
                    if (attr.type == ATTR_XOR_PEER_ADDRESS) {
                        peer = decodeXorAddress(attr.value);
                    } else if (attr.type == ATTR_DATA) {
                        data = attr.value;
                    }
                }
                if (peer != null && data != null) {
                    forwardToPeer(alloc, data, peer.ip, peer.port);
                }
                break;
            }

            default:
                break;
        }
    }

    private void forwardToPeer(Allocation srcAlloc, byte[] payload, String peerIp, int peerPort) {
        Allocation dstAlloc = allocationsByPort.get(peerPort);
        if (dstAlloc != null && dstAlloc != srcAlloc) {
            boolean matchesLocal = peerIp.equals(dstAlloc.relayIp)
                    || peerIp.equals(srcAlloc.relayIp)
                    || peerIp.equals("127.0.0.1")
                    || isPrivateIpv4(peerIp) && getPrivateLanIps().contains(peerIp);
            if (matchesLocal) {
                String srcIp = srcAlloc.relayIp;
                if (dstAlloc.permissions.contains(srcIp) || dstAlloc.permissions.contains(peerIp) || dstAlloc.permissions.contains("127.0.0.1")) {
                    deliverToAllocation(dstAlloc, payload, srcIp, srcAlloc.relayPort);
                    return;
                }
            }
        }

        try {
            InetAddress targetAddr = InetAddress.getByName(peerIp);
            DatagramPacket out = new DatagramPacket(payload, payload.length, targetAddr, peerPort);
            srcAlloc.relaySocket.send(out);
        } catch (IOException ignored) {
        }
    }

    private void deliverToAllocation(Allocation dstAlloc, byte[] payload, String fromIp, int fromPort) {
        Integer chanNum = dstAlloc.peerToChannel.get(fromIp + ":" + fromPort);
        if (chanNum == null) {
            chanNum = dstAlloc.peerToChannel.get("127.0.0.1:" + fromPort);
        }
        if (chanNum != null) {
            dstAlloc.client.send(buildChannelDataFrame(chanNum, payload, dstAlloc.client.isTcp));
        } else {
            byte[] txId = new byte[12];
            random.nextBytes(txId);
            List<byte[]> attrs = new ArrayList<>();
            attrs.add(encodeXorAddress(ATTR_XOR_PEER_ADDRESS, fromIp, fromPort));
            attrs.add(encodeAttr(ATTR_DATA, payload));
            dstAlloc.client.send(buildStunMessage(MSG_DATA_INDICATION, txId, attrs, null));
        }
    }

    private void startRelayUdpReader(Allocation alloc) {
        Thread t = new Thread(() -> {
            byte[] buf = new byte[65536];
            while (running && !alloc.closed && !alloc.relaySocket.isClosed()) {
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    alloc.relaySocket.receive(pkt);
                    String fromIp = normalizeIp(pkt.getAddress());
                    int fromPort = pkt.getPort();
                    if (!alloc.permissions.contains(fromIp) && !alloc.permissions.contains("127.0.0.1")) {
                        continue;
                    }
                    byte[] payload = Arrays.copyOfRange(pkt.getData(), pkt.getOffset(), pkt.getOffset() + pkt.getLength());
                    deliverToAllocation(alloc, payload, fromIp, fromPort);
                } catch (IOException e) {
                    break;
                }
            }
        }, "FD-TurnRelayUdp-" + alloc.relayPort);
        t.setDaemon(true);
        t.start();
    }

    private void sendUnauthorized(ClientEndpoint endpoint, int errorMsgType, byte[] txId) {
        List<byte[]> attrs = new ArrayList<>();
        attrs.add(encodeErrorCode(401, "Unauthorized"));
        attrs.add(encodeAttr(ATTR_REALM, REALM.getBytes(StandardCharsets.UTF_8)));
        attrs.add(encodeAttr(ATTR_NONCE, nonce.getBytes(StandardCharsets.UTF_8)));
        endpoint.send(buildStunMessage(errorMsgType, txId, attrs, null));
    }

    private boolean verifyAuth(StunMsg msg) {
        byte[] userBytes = null;
        StunAttr miAttr = null;
        for (StunAttr attr : msg.attrs) {
            if (attr.type == ATTR_USERNAME) {
                userBytes = attr.value;
            } else if (attr.type == ATTR_MESSAGE_INTEGRITY) {
                miAttr = attr;
                break;
            }
        }
        if (userBytes == null || miAttr == null || miAttr.value.length != 20) return false;
        String gotUser = new String(userBytes, StandardCharsets.UTF_8);
        if (!username.equals(gotUser)) return false;

        byte[] preHmac = Arrays.copyOfRange(msg.raw, 0, miAttr.offset);
        int adjustedLen = miAttr.offset - 20 + 24;
        writeU16(preHmac, 2, adjustedLen);
        byte[] expected = hmacSha1(integrityKey, preHmac);
        return expected != null && MessageDigest.isEqual(expected, miAttr.value);
    }

    private int parseLifetime(StunMsg msg) {
        for (StunAttr attr : msg.attrs) {
            if (attr.type == ATTR_LIFETIME && attr.value.length >= 4) {
                long raw = readU32(attr.value, 0);
                if (raw == 0) return 0;
                return (int) Math.min(raw, MAX_LIFETIME_SEC);
            }
        }
        return DEFAULT_LIFETIME_SEC;
    }

    private String getPreferredRelayIp(String hintIp) {
        if (hintIp != null && isPrivateIpv4(hintIp)) {
            return hintIp;
        }
        List<String> lans = getPrivateLanIps();
        if (!lans.isEmpty()) {
            return lans.get(0);
        }
        return "127.0.0.1";
    }

    private void pruneExpiredAllocations() {
        long now = System.currentTimeMillis();
        for (Allocation alloc : new ArrayList<>(allocations.values())) {
            if (alloc.expiresAtMs <= now) {
                removeAllocation(alloc);
            }
        }
    }

    private void removeAllocation(Allocation alloc) {
        if (alloc == null || alloc.closed) return;
        alloc.closed = true;
        allocations.remove(alloc.client.key, alloc);
        allocationsByPort.remove(alloc.relayPort, alloc);
        alloc.relaySocket.close();
    }

    private String randomHex(int numBytes) {
        byte[] b = new byte[numBytes];
        random.nextBytes(b);
        StringBuilder sb = new StringBuilder(numBytes * 2);
        for (byte value : b) {
            sb.append(String.format(Locale.US, "%02x", value & 0xFF));
        }
        return sb.toString();
    }

    private static String normalizeIp(InetAddress addr) {
        if (addr == null) return "127.0.0.1";
        String ip = addr.getHostAddress();
        if (ip == null) return "127.0.0.1";
        if (ip.startsWith("::ffff:")) return ip.substring(7);
        if ("::1".equals(ip) || "0:0:0:0:0:0:0:1".equals(ip)) return "127.0.0.1";
        return ip;
    }

    private static int pad4(int len) {
        return (4 - (len % 4)) % 4;
    }

    private static int readU16(byte[] b, int off) {
        return ((b[off] & 0xFF) << 8) | (b[off + 1] & 0xFF);
    }

    private static long readU32(byte[] b, int off) {
        return ((long) (b[off] & 0xFF) << 24)
                | ((long) (b[off + 1] & 0xFF) << 16)
                | ((long) (b[off + 2] & 0xFF) << 8)
                | (b[off + 3] & 0xFFL);
    }

    private static void writeU16(byte[] b, int off, int val) {
        b[off] = (byte) ((val >>> 8) & 0xFF);
        b[off + 1] = (byte) (val & 0xFF);
    }

    private static void writeU32(byte[] b, int off, long val) {
        b[off] = (byte) ((val >>> 24) & 0xFF);
        b[off + 1] = (byte) ((val >>> 16) & 0xFF);
        b[off + 2] = (byte) ((val >>> 8) & 0xFF);
        b[off + 3] = (byte) (val & 0xFF);
    }

    private static byte[] encodeAttr(int type, byte[] value) {
        int pad = pad4(value.length);
        byte[] out = new byte[4 + value.length + pad];
        writeU16(out, 0, type);
        writeU16(out, 2, value.length);
        System.arraycopy(value, 0, out, 4, value.length);
        return out;
    }

    private static byte[] encodeUint32Attr(int type, long value) {
        byte[] val = new byte[4];
        writeU32(val, 0, value);
        return encodeAttr(type, val);
    }

    private static byte[] encodeErrorCode(int code, String reason) {
        byte[] reasonBytes = reason.getBytes(StandardCharsets.UTF_8);
        byte[] val = new byte[4 + reasonBytes.length];
        val[2] = (byte) (code / 100);
        val[3] = (byte) (code % 100);
        System.arraycopy(reasonBytes, 0, val, 4, reasonBytes.length);
        return encodeAttr(ATTR_ERROR_CODE, val);
    }

    private static byte[] encodeXorAddress(int type, String ip, int port) {
        byte[] val = new byte[8];
        val[0] = 0;
        val[1] = 1; // IPv4
        int xorPort = (port ^ (STUN_MAGIC_COOKIE >>> 16)) & 0xFFFF;
        writeU16(val, 2, xorPort);
        long ipInt = ipv4ToInt(ip);
        writeU32(val, 4, (ipInt ^ (STUN_MAGIC_COOKIE & 0xFFFFFFFFL)) & 0xFFFFFFFFL);
        return encodeAttr(type, val);
    }

    private static Addr decodeXorAddress(byte[] buf) {
        if (buf == null || buf.length < 8 || buf[1] != 1) return null;
        int port = (readU16(buf, 2) ^ (STUN_MAGIC_COOKIE >>> 16)) & 0xFFFF;
        long ipInt = (readU32(buf, 4) ^ (STUN_MAGIC_COOKIE & 0xFFFFFFFFL)) & 0xFFFFFFFFL;
        String ip = ((ipInt >>> 24) & 0xFF) + "."
                + ((ipInt >>> 16) & 0xFF) + "."
                + ((ipInt >>> 8) & 0xFF) + "."
                + (ipInt & 0xFF);
        return new Addr(ip, port);
    }

    private static long ipv4ToInt(String ip) {
        try {
            String[] parts = ip.split("\\.");
            if (parts.length == 4) {
                return ((Long.parseLong(parts[0]) & 0xFFL) << 24)
                        | ((Long.parseLong(parts[1]) & 0xFFL) << 16)
                        | ((Long.parseLong(parts[2]) & 0xFFL) << 8)
                        | (Long.parseLong(parts[3]) & 0xFFL);
            }
        } catch (NumberFormatException ignored) {
        }
        return (127L << 24) | 1L;
    }

    private static StunMsg parseStunMessage(byte[] packet) {
        if (packet == null || packet.length < 20) return null;
        int type = readU16(packet, 0);
        if ((type & 0xC000) != 0) return null;
        if ((int) readU32(packet, 4) != STUN_MAGIC_COOKIE) return null;
        int msgLen = readU16(packet, 2);
        if (packet.length < 20 + msgLen) return null;

        byte[] txId = Arrays.copyOfRange(packet, 8, 20);
        List<StunAttr> attrs = new ArrayList<>();
        int off = 20;
        int end = 20 + msgLen;
        while (off + 4 <= end) {
            int attrType = readU16(packet, off);
            int attrLen = readU16(packet, off + 2);
            int valStart = off + 4;
            int valEnd = valStart + attrLen;
            if (valEnd > end) break;
            attrs.add(new StunAttr(attrType, off, Arrays.copyOfRange(packet, valStart, valEnd)));
            off = valEnd + pad4(attrLen);
        }
        return new StunMsg(type, txId, attrs, Arrays.copyOfRange(packet, 0, end));
    }

    private static byte[] buildStunMessage(int type, byte[] txId, List<byte[]> attrBuffers, byte[] hmacKey) {
        ByteArrayOutputStream bodyOut = new ByteArrayOutputStream();
        for (byte[] a : attrBuffers) {
            bodyOut.write(a, 0, a.length);
        }
        byte[] body = bodyOut.toByteArray();
        byte[] header = new byte[20];
        writeU16(header, 0, type);
        writeU32(header, 4, STUN_MAGIC_COOKIE & 0xFFFFFFFFL);
        System.arraycopy(txId, 0, header, 8, 12);

        if (hmacKey == null) {
            writeU16(header, 2, body.length);
            byte[] out = new byte[20 + body.length];
            System.arraycopy(header, 0, out, 0, 20);
            System.arraycopy(body, 0, out, 20, body.length);
            return out;
        }

        writeU16(header, 2, body.length + 24);
        byte[] preHmac = new byte[20 + body.length];
        System.arraycopy(header, 0, preHmac, 0, 20);
        System.arraycopy(body, 0, preHmac, 20, body.length);
        byte[] hmac = hmacSha1(hmacKey, preHmac);
        byte[] miAttr = encodeAttr(ATTR_MESSAGE_INTEGRITY, hmac == null ? new byte[20] : hmac);
        byte[] out = new byte[preHmac.length + miAttr.length];
        System.arraycopy(preHmac, 0, out, 0, preHmac.length);
        System.arraycopy(miAttr, 0, out, preHmac.length, miAttr.length);
        return out;
    }

    private static byte[] buildChannelDataFrame(int channelNumber, byte[] payload, boolean isTcp) {
        int pad = isTcp ? pad4(payload.length) : 0;
        byte[] frame = new byte[4 + payload.length + pad];
        writeU16(frame, 0, channelNumber);
        writeU16(frame, 2, payload.length);
        System.arraycopy(payload, 0, frame, 4, payload.length);
        return frame;
    }

    private static byte[] md5(byte[] data) {
        try {
            return MessageDigest.getInstance("MD5").digest(data);
        } catch (Exception e) {
            return new byte[16];
        }
    }

    private static byte[] hmacSha1(byte[] key, byte[] data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(key, "HmacSHA1"));
            return mac.doFinal(data);
        } catch (Exception e) {
            return null;
        }
    }

    private static String escapeJson(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' || c == '"') sb.append('\\');
            sb.append(c);
        }
        return sb.toString();
    }

    private static final class IpCandidate {
        final String ip;
        final int priority;
        IpCandidate(String ip, int priority) {
            this.ip = ip;
            this.priority = priority;
        }
    }

    private static final class Addr {
        final String ip;
        final int port;
        Addr(String ip, int port) {
            this.ip = ip;
            this.port = port;
        }
    }

    private static final class StunAttr {
        final int type;
        final int offset;
        final byte[] value;
        StunAttr(int type, int offset, byte[] value) {
            this.type = type;
            this.offset = offset;
            this.value = value;
        }
    }

    private static final class StunMsg {
        final int type;
        final byte[] txId;
        final List<StunAttr> attrs;
        final byte[] raw;
        StunMsg(int type, byte[] txId, List<StunAttr> attrs, byte[] raw) {
            this.type = type;
            this.txId = txId;
            this.attrs = attrs;
            this.raw = raw;
        }
    }

    private static final class ClientEndpoint {
        final String key;
        final String remoteIp;
        final int remotePort;
        final String localIp;
        final Socket tcpSocket;
        final DatagramSocket udpSocket;
        final boolean isTcp;
        final Object writeLock = new Object();

        ClientEndpoint(String key, String remoteIp, int remotePort, String localIp, Socket tcpSocket, DatagramSocket udpSocket) {
            this.key = key;
            this.remoteIp = remoteIp;
            this.remotePort = remotePort;
            this.localIp = localIp;
            this.tcpSocket = tcpSocket;
            this.udpSocket = udpSocket;
            this.isTcp = tcpSocket != null;
        }

        void send(byte[] data) {
            if (isTcp) {
                synchronized (writeLock) {
                    try {
                        if (!tcpSocket.isClosed()) {
                            OutputStream os = tcpSocket.getOutputStream();
                            os.write(data);
                            os.flush();
                        }
                    } catch (IOException ignored) {
                    }
                }
            } else if (udpSocket != null && !udpSocket.isClosed()) {
                try {
                    InetAddress addr = InetAddress.getByName(remoteIp);
                    udpSocket.send(new DatagramPacket(data, data.length, addr, remotePort));
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static final class Allocation {
        final ClientEndpoint client;
        final DatagramSocket relaySocket;
        final int relayPort;
        final String relayIp;
        volatile long expiresAtMs;
        volatile boolean closed = false;
        final Set<String> permissions = ConcurrentHashMap.newKeySet();
        final Map<Integer, String> channelToPeer = new ConcurrentHashMap<>();
        final Map<String, Integer> peerToChannel = new ConcurrentHashMap<>();

        Allocation(ClientEndpoint client, DatagramSocket relaySocket, String relayIp, long expiresAtMs) {
            this.client = client;
            this.relaySocket = relaySocket;
            this.relayPort = relaySocket.getLocalPort();
            this.relayIp = relayIp;
            this.expiresAtMs = expiresAtMs;
        }
    }
}
