import { defineConfig } from '@playwright/test';
export default defineConfig({
 testDir:'./tests',testMatch:'location-tools.spec.ts',outputDir:'./test-results/location-tools',
 use:{baseURL:'http://127.0.0.1:5178',trace:'retain-on-failure',launchOptions:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}},
 webServer:{command:'npm run dev -- --host 127.0.0.1 --port 5178 --strictPort',url:'http://127.0.0.1:5178',env:{VITE_SUPABASE_URL:'http://127.0.0.1:54328',VITE_SUPABASE_ANON_KEY:'test-public-key',VITE_INVENTORY_MODE:''}},
});
