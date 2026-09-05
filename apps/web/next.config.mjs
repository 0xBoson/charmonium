/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Consume the shared workspace package straight from TS source.
  transpilePackages: ["@charmonium/shared"],
  async rewrites() {
    // Proxy API + WS to the local Charmonium server so the browser uses same-origin.
    const server = process.env.CHARMONIUM_SERVER ?? "http://127.0.0.1:8787";
    return [{ source: "/api/:path*", destination: `${server}/api/:path*` }];
  },
};

export default nextConfig;
