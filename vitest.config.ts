import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { env: {
      NODE_ENV: 'test', TWO_FACTOR_METHOD: 'totp', FREE_ONBOARDING: '0',
      // a real .env (mail account, SMS key, payment keys) must never leak into a test run: blank values stop dotenv from filling them in
      SMTP_HOST: '', SMTP_PORT: '', SMTP_SECURE: '', SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: '', MAIL_FROM: '', RESEND_API_KEY: '',
      MSG91_AUTH_KEY: '', MSG91_OTP_TEMPLATE: '', RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '', TEST_OTP: '',
      CORS_ORIGIN: '', REDIS_URL: '', S3_BUCKET: '', BLOB_READ_WRITE_TOKEN: '', EINVOICE_GSP_URL: '', EINVOICE_GSP_TOKEN: '',
    }, fileParallelism: false, testTimeout: 20000, hookTimeout: 30000 },
});
