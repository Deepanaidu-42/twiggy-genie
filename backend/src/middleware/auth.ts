import { type NextFunction, type Request, type Response } from "express";
import { type PrismaClient, type User } from "@prisma/client";
import { verifyAuthToken, type AuthTokenPayload } from "../lib/auth.js";
import { AppError } from "../lib/errors.js";

declare global {
  namespace Express {
    interface Request {
      auth?: AuthTokenPayload;
      user?: User;
    }
  }
}

export function createRequireAuth(prisma: PrismaClient) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.header("authorization");
      if (!header || !header.startsWith("Bearer ")) {
        throw new AppError(
          401,
          "AUTH_REQUIRED",
          "Missing or malformed Authorization Bearer token.",
        );
      }

      const token = header.slice("Bearer ".length).trim();
      if (!token) {
        throw new AppError(
          401,
          "AUTH_REQUIRED",
          "Authorization Bearer token is empty.",
        );
      }

      const payload = verifyAuthToken(token);
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
      });
      if (!user) {
        throw new AppError(
          401,
          "USER_NOT_FOUND",
          "Authenticated user no longer exists.",
        );
      }

      req.auth = payload;
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Blocks automated AI agent contexts from approving orders on behalf of a human.
 */
export function requireHumanActor(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  const actorHeader = req.header("x-twiggy-actor")?.trim().toLowerCase();
  if (req.auth?.actor === "mcp-agent" || actorHeader === "mcp-agent") {
    return next(
      new AppError(
        403,
        "AGENT_APPROVAL_FORBIDDEN",
        "AI agents cannot approve orders. Explicit human confirmation is required.",
      ),
    );
  }
  next();
}
