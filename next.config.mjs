/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
  // @huggingface/transformers is only ever used client-side (via a
  // dynamic import in lib/concept-search.ts). Marking it external on
  // the server side prevents Next from trying to bundle the
  // onnxruntime-node native bindings during SSR build.
  serverExternalPackages: ['@huggingface/transformers'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ]
  },
}

export default nextConfig
