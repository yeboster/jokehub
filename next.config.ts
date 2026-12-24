import type {NextConfig} from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  // No other site may frame the app (clickjacking on rate, delete, sign-in).
  // Production only: Firebase Studio shows the dev server in an iframe.
  // Deliberately not a full CSP: script and connect sources for Firebase Auth
  // and Firestore need testing against a real deployment first.
  ...(process.env.NODE_ENV === 'production'
    ? [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        { key: 'X-Frame-Options', value: 'DENY' },
      ]
    : []),
];

// The app renders exactly one image (`src/components/logo.tsx`, a local file),
// so there is no remote host to allow. The `picsum.photos` pattern this used to
// carry predated the placeholder jokes that round 3 deleted.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
};

export default nextConfig;
