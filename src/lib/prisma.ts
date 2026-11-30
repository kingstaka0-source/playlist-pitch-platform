import { assertSafeDatabase } from "./databaseGuard";
import { PrismaClient } from "@prisma/client";

assertSafeDatabase();
const prisma = new PrismaClient();

export default prisma;