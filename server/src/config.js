import { z } from 'zod'
import { phone } from './http.js'

export function loadConfig(env = process.env) {
  const config = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_ORIGIN: z.url().default('http://localhost:5173'),
    MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
    JWT_SECRET: z.string().min(32),
    SMS_PUBLIC_PILOT: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
    SMS_GATEWAY_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/).default(''),
    SMS_OTP_TEST_NUMBERS: z.string().default('').transform(value => value.split(',').map(number => number.trim()).filter(Boolean))
      .pipe(z.array(phone).max(10)),
    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
    REDIS_URL: z.string().optional(),
    CLOUDINARY_CLOUD_NAME: z.string().optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
    RESERVATION_MINUTES: z.coerce.number().int().min(1).max(60).default(5).transform(minutes => Math.min(minutes, 5)),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax')
  }).parse(env)

  if (Boolean(config.SMS_GATEWAY_TOKEN) !== Boolean(config.SMS_OTP_TEST_NUMBERS.length)) {
    throw new Error('Set both SMS_GATEWAY_TOKEN and SMS_OTP_TEST_NUMBERS, or leave both blank.')
  }
  if (config.NODE_ENV === 'production' && config.SMS_GATEWAY_TOKEN && !config.SMS_PUBLIC_PILOT) {
    throw new Error('Set SMS_PUBLIC_PILOT=true to enable hosted SMS sign-in.')
  }
  if (config.SMS_PUBLIC_PILOT && (!config.SMS_GATEWAY_TOKEN || !/^rediss:\/\//.test(config.REDIS_URL ?? ''))) {
    throw new Error('Hosted SMS sign-in requires a gateway token, test numbers, and a TLS Redis URL.')
  }
  if (config.COOKIE_SAME_SITE === 'none' && config.NODE_ENV !== 'production') {
    throw new Error('SameSite=None requires a secure production cookie.')
  }
  return config
}
