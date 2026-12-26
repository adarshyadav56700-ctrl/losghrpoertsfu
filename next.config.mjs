/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      { source: '/api/okx/open-interest', destination: 'https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=XAU-USDT-SWAP' },
      { source: '/api/okx/trades', destination: 'https://www.okx.com/api/v5/market/trades?instId=XAU-USDT-SWAP&limit=500' },
    ]
  },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }]
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
