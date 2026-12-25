import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import { getEnv } from "../config/env.js";
import { AppError } from "./errors.js";

export type TokenActor = "user" | "mcp-agent";

export interface AuthTokenPayload {
  sub: string;
  isEvalUser: boolean;
  actor: TokenActor;
  jti?: string;
}

const BCRYPT_ROUNDS = 10;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function signAuthToken(payload: AuthTokenPayload): string {
  const env = getEnv();
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
    algorithm: "HS256",
  };
  return jwt.sign(
    {
      sub: payload.sub,
      isEvalUser: payload.isEvalUser,
      actor: payload.actor,
    },
    env.JWT_SECRET,
    options,
  );
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const env = getEnv();
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    if (typeof decoded !== "object" || decoded === null) {
      throw new AppError(401, "INVALID_TOKEN", "Malformed authentication token");
    }
    const sub = decoded.sub;
    const isEvalUser = (decoded as Record<string, unknown>).isEvalUser === true;
    const rawActor = (decoded as Record<string, unknown>).actor;
    const actor: TokenActor = rawActor === "mcp-agent" ? "mcp-agent" : "user";

    if (typeof sub !== "string" || sub.length === 0) {
      throw new AppError(401, "INVALID_TOKEN", "Token missing subject claim");
    }
    return { sub, isEvalUser, actor };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(
      401,
      "INVALID_TOKEN",
      "Authentication token is invalid or expired",
    );
  }
}
