import { connection } from "next/server";
import { pumpService } from "@/lib/server/runtime";

// «Пампы» (PRD §10.10): the coins that pumped at least 3 times in a year, made anew once an hour
export async function GET() {
  await connection();
  return Response.json(pumpService().get());
}
