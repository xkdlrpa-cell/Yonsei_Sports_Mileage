import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 서버에서 읽는 CSV(data/)가 배포 번들에 빠지지 않게 명시한다
  outputFileTracingIncludes: {
    "/**": ["./data/catalog/*.csv", "./data/mileage/*.csv", "./data/sample/*.csv"],
  },
};

export default nextConfig;
