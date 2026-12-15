// Production builds use webpack (`next build --webpack` in package.json), not Turbopack.
// The Cloudflare Worker is one script that every cold start must compile before it can
// answer, so its size is time on a fresh instance. Turbopack's server output gave each
// route its own near-identical copy of shared chunks: a 58.6 MB Worker. Webpack shares
// them: 46.8 MB, about a fifth less to compile (Dec 15). Check the Worker's size
// before switching back.
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Next.js 16 blocks dev assets when the browser host is not the bind host.
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  transpilePackages: ['@tapestrai/ui', '@tapestrai/graphql', '@tapestrai/mcp-server', '@tapestrai/surface-sdk'],
  serverExternalPackages: ['xlsx', 'unpdf', 'pdfkit', 'fontkit', 'linebreak'],
  experimental: {
    optimizePackageImports: ['@tapestrai/ui'],
  },
  images: {
    remotePatterns: [
      {
        protocol: 'http',
        hostname: 'localhost',
      },
    ],
  },
  // Pages that moved. Old links and bookmarks land on the new place, query string kept.
  async redirects() {
    return [
      // Compliance is a business tool in Tools, not an admin page. Fund thresholds are targets read
      // on the Results tab, so the old thresholds page lands there.
      { source: '/admin/compliance/funds', destination: '/compliance', permanent: false },
      { source: '/compliance/funds', destination: '/compliance', permanent: false },
      { source: '/admin/compliance', destination: '/compliance', permanent: true },
      { source: '/admin/compliance/:path*', destination: '/compliance/:path*', permanent: true },
      // Views, population filters and scope filters are built in one place, Tools, Views.
      { source: '/admin/filters', destination: '/views?kind=filters', permanent: true },
      // Data quality rules are the Rules tab of the Data quality page, as Compliance's are.
      { source: '/quality/rules', destination: '/quality?tab=rules', permanent: false },
      // Fund reconciliation is a surface (surfaces/fund-rec): it reads the client's NAV schema.
      { source: '/fund-rec', destination: '/s/fund-rec', permanent: true },
      { source: '/fund-rec/:fundId', destination: '/s/fund-rec?fund=:fundId', permanent: true },
      // The Knowledge graph page was renamed Data Fabric.
      { source: '/knowledge-graph', destination: '/data-fabric', permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Credentials', value: 'true' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,OPTIONS,PATCH,DELETE,POST,PUT' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version' },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
