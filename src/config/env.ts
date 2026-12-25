import "dotenv/config";
import { z } from "zod";

const positiveInteger = z.coerce.number().int().positive();
const requiredSecret = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith("replace-"));

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
  MONGODB_DB_NAME: z.string().min(1),
  GEMINI_API_KEY: requiredSecret,
  GEMINI_MODEL: z.string().min(1),
  SESSION_SECRET: requiredSecret.refine((value) => value.length >= 32),
  CLIENT_ORIGIN: z.url().refine((value) => {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  }),
  MAX_MESSAGE_LENGTH: positiveInteger,
  MAX_CONTEXT_MESSAGES: positiveInteger,
  MAX_INPUT_TOKENS: positiveInteger,
  MAX_OUTPUT_TOKENS: positiveInteger,
  AI_TIMEOUT_MS: positiveInteger,
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
  throw new Error(`Invalid or missing environment variables: ${fields.join(", ")}`);
}

export const env = result.data;
