/**
 * Samples TLS handshakes and prints negotiated groups, ciphers, and certificate
 * public-key types for post-quantum migration audits.
 */
import tls from "node:tls";
import { DEFAULT_TLS_GROUPS, tlsConnectOptions } from "../server/tls.ts";

const targets = process.argv.slice(2);
const defaults = [
  "api.openai.com:443",
  "generativelanguage.googleapis.com:443",
];

async function probe(hostPort: string): Promise<void> {
  const [host, portRaw] = hostPort.split(":");
  const port = Number(portRaw ?? 443);
  const connect = tlsConnectOptions({ servername: host, rejectUnauthorized: true });

  await new Promise<void>((resolve, reject) => {
    const socket = tls.connect(port, host, connect, () => {
      const cert = socket.getPeerCertificate();
      const pk = cert.asn1Curve || cert.bits || cert.pubkey?.type;
      console.log(
        JSON.stringify(
          {
            host: hostPort,
            protocol: socket.getProtocol(),
            cipher: socket.getCipher(),
            ephemeral: socket.getEphemeralKeyInfo?.() ?? null,
            peerSignature: cert.signatureAlgorithm,
            peerPublicKey: pk,
            issuer: cert.issuer?.O,
            groupsConfigured: process.env.TLS_GROUPS?.trim() || DEFAULT_TLS_GROUPS,
          },
          null,
          2
        )
      );
      socket.end();
      resolve();
    });
    socket.on("error", reject);
  });
}

const list = targets.length > 0 ? targets : defaults;
for (const target of list) {
  await probe(target);
}