import { assertSafeDatabase } from "./lib/databaseGuard";
import { PrismaClient } from '@prisma/client';

assertSafeDatabase();
export const prisma = new PrismaClient();
