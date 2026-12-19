import express from "express";
import { createServer as createViteServer } from "vite";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import dotenv from "dotenv";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";

dotenv.config();

const DEV_JWT_SECRET = "georeal-ai-secret-key-12345";
const configuredJwtSecret = process.env.JWT_SECRET?.trim() ?? "";
if (!configuredJwtSecret && process.env.NODE_ENV === "production") {
  console.error("JWT_SECRET is required when NODE_ENV=production. Refusing to start.");
  process.exit(1);
}
const JWT_SECRET = configuredJwtSecret || DEV_JWT_SECRET;

// Initialize SQLite (supports DATABASE_PATH environment variable for production docker persistence volumes)
const dbPath = process.env.DATABASE_PATH || "database.sqlite";
if (dbPath.includes("/")) {
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
}
const db = new Database(dbPath);

// Enable Write-Ahead Logging (WAL) mode for superior production database concurrency and speed
db.pragma("journal_mode = WAL");

// Initialize Database Schema
db.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT 'Georgia',
    subscription_plan TEXT DEFAULT 'free',
    expires_at TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    company_id TEXT,
    country TEXT NOT NULL DEFAULT 'Georgia',
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT,
    role TEXT DEFAULT 'owner',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id)
  );
`);

// Migration: ensure country column exists
try {
  const companyCols = db.prepare("PRAGMA table_info(companies)").all() as any[];
  if (!companyCols.some(col => col.name === "country")) {
    db.prepare("ALTER TABLE companies ADD COLUMN country TEXT NOT NULL DEFAULT 'Georgia'").run();
  }
  if (!companyCols.some(col => col.name === "expires_at")) {
    db.prepare("ALTER TABLE companies ADD COLUMN expires_at TEXT").run();
  }
  const userCols = db.prepare("PRAGMA table_info(users)").all() as any[];
  if (!userCols.some(col => col.name === "country")) {
    db.prepare("ALTER TABLE users ADD COLUMN country TEXT NOT NULL DEFAULT 'Georgia'").run();
  }
} catch (e) {
  console.error("Migration error:", e);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    budget REAL,
    city TEXT,
    district TEXT,
    rooms INTEGER,
    status TEXT DEFAULT 'New',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id)
  );

  CREATE TABLE IF NOT EXISTS properties (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    property_type TEXT DEFAULT 'Apartment',
    city TEXT DEFAULT 'Tbilisi',
    district TEXT,
    address TEXT,
    price REAL DEFAULT 0,
    rooms INTEGER DEFAULT 0,
    area REAL DEFAULT 0,
    lat REAL,
    lng REAL,
    status TEXT DEFAULT 'available',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id)
  );

  CREATE TABLE IF NOT EXISTS deals (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    lead_id TEXT,
    property_id TEXT,
    amount REAL,
    status TEXT DEFAULT 'Prospect',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id)
  );

  CREATE TABLE IF NOT EXISTS ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_ai_usage_company_kind_time
    ON ai_usage (company_id, kind, createdAt);
`);

function parseBudget(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const cleaned = String(value).replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? amount : null;
}

function migrateLeadBudgets() {
  const columns = db.prepare("PRAGMA table_info(leads)").all() as { name: string; type: string }[];
  const budgetColumn = columns.find((column) => column.name === "budget");
  const budgetType = String(budgetColumn?.type || "").toUpperCase();
  const rows = db.prepare("SELECT * FROM leads").all() as Record<string, unknown>[];

  if (budgetType !== "REAL" && budgetType !== "NUMERIC" && budgetType !== "INTEGER") {
    db.exec(`
      CREATE TABLE leads_budget_migrated (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        budget REAL,
        city TEXT,
        district TEXT,
        rooms INTEGER,
        status TEXT DEFAULT 'New',
        createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (company_id) REFERENCES companies(id)
      );
    `);
    const insert = db.prepare(`
      INSERT INTO leads_budget_migrated (id, company_id, name, phone, email, budget, city, district, rooms, status, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const migrate = db.transaction(() => {
      for (const row of rows) {
        insert.run(
          row.id,
          row.company_id,
          row.name,
          row.phone ?? null,
          row.email ?? null,
          parseBudget(row.budget),
          row.city ?? null,
          row.district ?? null,
          row.rooms ?? null,
          row.status ?? "New",
          row.createdAt ?? null
        );
      }
      db.exec("DROP TABLE leads");
      db.exec("ALTER TABLE leads_budget_migrated RENAME TO leads");
    });
    migrate();
    return;
  }

  const update = db.prepare("UPDATE leads SET budget = ? WHERE id = ?");
  const normalize = db.transaction(() => {
    for (const row of rows) {
      const parsed = parseBudget(row.budget);
      if (row.budget !== parsed) update.run(parsed, row.id);
    }
  });
  normalize();
}

migrateLeadBudgets();

const DEMO_SANDBOX_HOURS = 12;
const DEMO_SANDBOX_LIMIT_PER_HOUR = 20;
const demoSandboxHits = new Map<string, number[]>();

function newId(): string {
  return crypto.randomBytes(9).toString("base64url");
}

const DEMO_COUNTRIES = ["Georgia", "Armenia", "Kazakhstan"] as const;
type DemoCountry = typeof DEMO_COUNTRIES[number];

function isDemoCountry(value: unknown): value is DemoCountry {
  return typeof value === "string" && (DEMO_COUNTRIES as readonly string[]).includes(value);
}

function seedCompany(companyId: string, country: DemoCountry = "Georgia") {
  const lead1 = `${companyId}-lead-1`;
  const lead2 = `${companyId}-lead-2`;
  const prop1 = `${companyId}-prop-1`;
  const prop2 = `${companyId}-prop-2`;

  const seeds: Record<DemoCountry, {
    leads: [string, string, string, number, string, string, number, string][];
    properties: [string, string, string, string, string, string, number, number, number, number, number][];
    dealAmount: number;
  }> = {
    Georgia: {
      leads: [
        ["Alexander Petrov", "+995 555 123 456", "alex@example.com", 120000, "Tbilisi", "Vake", 2, "Contacted"],
        ["Sofia Karapetyan", "+374 91 765 432", "sofia@example.com", 85000, "Yerevan", "Kentron", 1, "New"],
      ],
      properties: [
        ["Modern 2-Bedroom Apartment in Vake", "Beautiful cozy apartment in the heart of Vake district. Excellent view, newly renovated, modern furniture and built-in appliances.", "Apartment", "Tbilisi", "Vake", "Chavchavadze Ave 37", 115000, 2, 75, 41.7115, 44.7554],
        ["Cozy Loft in Old Tbilisi", "Charming boutique atmosphere. Vintage style details with a modern touch, perfect for rent or personal stays in historic area.", "Apartment", "Tbilisi", "Old Tbilisi", "Kote Afkhazi St 22", 95000, 1, 45, 41.6917, 44.8058],
      ],
      dealAmount: 115000,
    },
    Armenia: {
      leads: [
        ["Armen Sargsyan", "+374 91 111 222", "armen@example.com", 110000, "Yerevan", "Kentron", 2, "Contacted"],
        ["Lilit Petrosyan", "+374 93 333 444", "lilit@example.com", 80000, "Gyumri", "Center", 1, "New"],
      ],
      properties: [
        ["Bright Apartment in Kentron, Yerevan", "Renovated apartment near Republic Square with a quiet courtyard and modern furniture.", "Apartment", "Yerevan", "Kentron", "Abovyan St 12", 105000, 2, 68, 40.1776, 44.5126],
        ["Cozy Flat in Gyumri", "Compact apartment in the historic center, suitable for a small family or rental stay.", "Apartment", "Gyumri", "Center", "Rizhkov St 8", 72000, 1, 42, 40.7853, 43.8419],
      ],
      dealAmount: 105000,
    },
    Kazakhstan: {
      leads: [
        ["Aidos Nurlan", "+7 701 111 2233", "aidos@example.com", 130000, "Astana", "Esil", 2, "Contacted"],
        ["Aigerim Sadyk", "+7 702 444 5566", "aigerim@example.com", 90000, "Almaty", "Medeu", 1, "New"],
      ],
      properties: [
        ["Modern Apartment in Astana", "New apartment in Esil district with an open kitchen and city views.", "Apartment", "Astana", "Esil", "Dostyk St 5", 125000, 2, 74, 51.1283, 71.4305],
        ["Sunny Flat in Almaty", "Bright apartment near the mountains, suitable for living or rental.", "Apartment", "Almaty", "Medeu", "Dostyk Ave 120", 98000, 1, 48, 43.2384, 76.9455],
      ],
      dealAmount: 125000,
    },
  };

  const seed = seeds[country];
  const insertLead = db.prepare(`
    INSERT INTO leads (id, company_id, name, phone, email, budget, city, district, rooms, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertLead.run(lead1, companyId, ...seed.leads[0]);
  insertLead.run(lead2, companyId, ...seed.leads[1]);

  const insertProperty = db.prepare(`
    INSERT INTO properties (id, company_id, title, description, property_type, city, district, address, price, rooms, area, lat, lng, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')
  `);
  insertProperty.run(prop1, companyId, ...seed.properties[0]);
  insertProperty.run(prop2, companyId, ...seed.properties[1]);

  db.prepare(`
    INSERT INTO deals (id, company_id, lead_id, property_id, amount, status)
    VALUES (?, ?, ?, ?, ?, 'Negotiation')
  `).run(`${companyId}-deal-1`, companyId, lead1, prop1, seed.dealAmount);
}

function deleteCompanyData(companyId: string) {
  db.prepare("DELETE FROM ai_usage WHERE company_id = ?").run(companyId);
  db.prepare("DELETE FROM deals WHERE company_id = ?").run(companyId);
  db.prepare("DELETE FROM properties WHERE company_id = ?").run(companyId);
  db.prepare("DELETE FROM leads WHERE company_id = ?").run(companyId);
  db.prepare("DELETE FROM users WHERE company_id = ?").run(companyId);
  db.prepare("DELETE FROM companies WHERE id = ?").run(companyId);
}

function purgeExpiredSandboxes() {
  const expired = db.prepare(`
    SELECT id FROM companies
    WHERE expires_at IS NOT NULL AND expires_at <= datetime('now')
  `).all() as { id: string }[];

  for (const row of expired) {
    deleteCompanyData(row.id);
  }

  if (expired.length > 0) {
    console.log(`Removed ${expired.length} expired demo sandbox${expired.length === 1 ? "" : "es"}.`);
  }
}

function removeSharedDemo() {
  const rows = db.prepare(`
    SELECT id FROM companies WHERE id = 'demo-company-123'
    UNION
    SELECT company_id AS id FROM users
    WHERE id = 'demo-user-123' OR email = 'demo@vistareal.ai'
  `).all() as { id: string | null }[];

  const companyIds = new Set(rows.map(row => row.id).filter((id): id is string => !!id));
  for (const companyId of companyIds) {
    deleteCompanyData(companyId);
  }

  db.prepare("DELETE FROM users WHERE id = 'demo-user-123' OR email = 'demo@vistareal.ai'").run();
}

function companyExpiresAt(companyId: string | null | undefined): string | null {
  if (!companyId) return null;
  const company = db.prepare("SELECT expires_at FROM companies WHERE id = ?").get(companyId) as { expires_at: string | null } | undefined;
  return company?.expires_at ?? null;
}

const AI_CHAT_LIMIT = 20;
const AI_GENERATE_LIMIT = 10;
type AiUsageKind = "chat" | "generate";

function aiUsageLimit(kind: AiUsageKind): number {
  return kind === "chat" ? AI_CHAT_LIMIT : AI_GENERATE_LIMIT;
}

function parseSqliteUtc(value: string): number {
  const trimmed = value.trim();
  const withT = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(withT) ? withT : `${withT}Z`;
  return new Date(iso).getTime();
}

function aiUsageCount(companyId: string, kind: AiUsageKind): number {
  const lifetime = companyExpiresAt(companyId) != null;
  const sql = lifetime
    ? "SELECT COUNT(*) as count FROM ai_usage WHERE company_id = ? AND kind = ?"
    : "SELECT COUNT(*) as count FROM ai_usage WHERE company_id = ? AND kind = ? AND createdAt >= datetime('now', '-1 day')";
  const row = db.prepare(sql).get(companyId, kind) as { count: number } | undefined;
  return row?.count ?? 0;
}

function aiRetryAfterSeconds(companyId: string, kind: AiUsageKind): number {
  const expiresAt = companyExpiresAt(companyId);
  if (expiresAt) {
    const remaining = parseSqliteUtc(expiresAt) - Date.now();
    return Number.isFinite(remaining) ? Math.max(1, Math.ceil(remaining / 1000)) : 60;
  }

  const oldest = db.prepare(`
    SELECT createdAt FROM ai_usage
    WHERE company_id = ? AND kind = ? AND createdAt >= datetime('now', '-1 day')
    ORDER BY createdAt ASC
    LIMIT 1
  `).get(companyId, kind) as { createdAt: string } | undefined;
  if (!oldest?.createdAt) return 60;
  const resetAt = parseSqliteUtc(oldest.createdAt) + 24 * 60 * 60 * 1000;
  if (!Number.isFinite(resetAt)) return 60;
  return Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
}

function denyAiQuota(res: { status: (code: number) => { json: (body: unknown) => void } }, companyId: string, kind: AiUsageKind): boolean {
  if (aiUsageCount(companyId, kind) < aiUsageLimit(kind)) return false;
  res.status(429).json({
    error: "AI limit exceeded",
    code: "QUOTA_EXCEEDED",
    retryAfter: aiRetryAfterSeconds(companyId, kind),
  });
  return true;
}

function commitAiUsage(companyId: string, kind: AiUsageKind): boolean {
  const run = db.transaction(() => {
    if (aiUsageCount(companyId, kind) >= aiUsageLimit(kind)) return false;
    db.prepare("INSERT INTO ai_usage (company_id, kind) VALUES (?, ?)").run(companyId, kind);
    return true;
  });
  return run();
}

function finishExternalAi(res: any, companyId: string, kind: AiUsageKind, body: unknown) {
  if (!commitAiUsage(companyId, kind)) {
    res.status(429).json({
      error: "AI limit exceeded",
      code: "QUOTA_EXCEEDED",
      retryAfter: aiRetryAfterSeconds(companyId, kind),
    });
    return;
  }
  res.json(body);
}

function isExpiredSandbox(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const now = db.prepare("SELECT datetime('now') as now").get() as { now: string };
  return expiresAt <= now.now;
}

function allowDemoSandbox(ip: string): boolean {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const hits = (demoSandboxHits.get(ip) || []).filter(timestamp => now - timestamp < windowMs);
  if (hits.length >= DEMO_SANDBOX_LIMIT_PER_HOUR) {
    demoSandboxHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  demoSandboxHits.set(ip, hits);
  return true;
}

function clientIp(req: { headers: Record<string, unknown>; socket?: { remoteAddress?: string } }): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

try {
  removeSharedDemo();
  purgeExpiredSandboxes();
} catch (e) {
  console.error("Failed to reset shared demo data:", e);
}

let openaiInstance: OpenAI | null = null;

function getOpenAI(): OpenAI {
  if (!openaiInstance) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not configured in your application environment.");
    }
    openaiInstance = new OpenAI({ apiKey });
  }
  return openaiInstance;
}

let geminiInstance: GoogleGenAI | null = null;

function getGemini_ai(): GoogleGenAI {
  if (!geminiInstance) {
    const apiKey = process.env.GEMINI_API_KEY;
    geminiInstance = new GoogleGenAI({
      apiKey: apiKey || "",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        }
      }
    });
  }
  return geminiInstance;
}

function convertSchema(schema: any): any {
  if (!schema || typeof schema !== "object") return schema;
  const newSchema = { ...schema };
  if (typeof newSchema.type === "string") {
    newSchema.type = newSchema.type.toLowerCase();
  }
  if (newSchema.properties && typeof newSchema.properties === "object") {
    const newProps: any = {};
    for (const key of Object.keys(newSchema.properties)) {
      newProps[key] = convertSchema(newSchema.properties[key]);
    }
    newSchema.properties = newProps;
  }
  if (newSchema.items && typeof newSchema.items === "object") {
    newSchema.items = convertSchema(newSchema.items);
  }
  return newSchema;
}

function convertGeminiHistoryToOpenAI(contents: any[]): any[] {
  const result: any[] = [];
  const openToolCalls: Record<string, string> = {};
  
  for (let i = 0; i < contents.length; i++) {
    const msg = contents[i];
    const role = msg.role === "model" ? "assistant" : "user";
    const parts = Array.isArray(msg.parts) ? msg.parts : (typeof msg.parts === "string" ? [{ text: msg.parts }] : []);
    
    const texts: string[] = [];
    const toolCalls: any[] = [];
    const toolResponses: any[] = [];
    
    for (let pIndex = 0; pIndex < parts.length; pIndex++) {
      const part = parts[pIndex];
      if (part.text) {
        texts.push(part.text);
      } else if (part.functionCall) {
        const callId = `call_${i}_${pIndex}`;
        const fCall = part.functionCall;
        toolCalls.push({
          id: callId,
          type: "function",
          function: {
            name: fCall.name,
            arguments: typeof fCall.args === "object" ? JSON.stringify(fCall.args) : (fCall.args || "{}")
          }
        });
        openToolCalls[fCall.name] = callId;
      } else if (part.functionResponse) {
        const fResp = part.functionResponse;
        const matchingId = openToolCalls[fResp.name] || `call_orphan_${i}_${pIndex}`;
        toolResponses.push({
          role: "tool",
          tool_call_id: matchingId,
          name: fResp.name,
          content: typeof fResp.response === "object" ? JSON.stringify(fResp.response) : String(fResp.response || "{}")
        });
      }
    }
    
    if (toolResponses.length > 0) {
      for (const tr of toolResponses) {
        result.push(tr);
      }
    } else {
      const openAIMsg: any = { role };
      if (texts.length > 0) {
        openAIMsg.content = texts.join("\n");
      }
      if (toolCalls.length > 0) {
        openAIMsg.tool_calls = toolCalls;
      }
      if (openAIMsg.content !== undefined || openAIMsg.tool_calls !== undefined) {
        result.push(openAIMsg);
      }
    }
  }
  
  return result;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // Auth Middleware
  const authenticate = async (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.split(" ")[1];
    
    if (!token || token === "null" || token === "undefined") {
      return res.status(401).json({ error: "No valid authentication token provided" });
    }

    try {
      const decoded: any = jwt.verify(token, JWT_SECRET);
      const user = db.prepare("SELECT * FROM users WHERE id = ?").get(decoded.id) as any;
      
      if (!user) {
        return res.status(401).json({ error: "User profile not found." });
      }

      const expiresAt = companyExpiresAt(user.company_id);
      if (isExpiredSandbox(expiresAt)) {
        return res.status(401).json({ error: "Invalid or expired session token" });
      }
      
      req.user = { 
        id: user.id, 
        company_id: user.company_id, 
        role: user.role, 
        name: user.name,
        country: user.country,
        ephemeral: !!expiresAt
      };
      next();
    } catch (err: any) {
      console.error("[Auth] Token verification failed:", err.message);
      res.status(401).json({ error: "Invalid or expired session token" });
    }
  };

  // --- Auth Routes ---
  app.post("/api/auth/register", async (req, res) => {
    const { email, password, name, country } = req.body;
    
    if (!email || !password || !country) {
      return res.status(400).json({ error: "Email, password and country are required" });
    }

    try {
      // Check if user exists
      const existingUser = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
      if (existingUser) {
        return res.status(400).json({ error: "Email already in use" });
      }

      const userId = Math.random().toString(36).substring(2, 15);
      const companyId = Math.random().toString(36).substring(2, 15);
      const hashedPassword = await bcrypt.hash(password, 10);

      // Create company
      db.prepare("INSERT INTO companies (id, name, country) VALUES (?, ?, ?)").run(companyId, name ? `${name}'s Agency` : "My Agency", country);
      
      // Create user
      db.prepare("INSERT INTO users (id, company_id, email, password, name, role, country) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(userId, companyId, email, hashedPassword, name || email.split("@")[0], "owner", country);

      const token = jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: "7d" });
      
      res.json({
        token,
        user: {
          id: userId,
          name: name || email.split("@")[0],
          role: "owner",
          company_id: companyId,
          country
        }
      });
    } catch (err: any) {
      console.error("Registration error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/auth/demo", async (req, res) => {
    const ip = clientIp(req);
    if (!allowDemoSandbox(ip)) {
      return res.status(429).json({ error: "Too many demo sandboxes. Try again later." });
    }

    try {
      const country = isDemoCountry(req.body?.country) ? req.body.country : "Georgia";
      const userId = newId();
      const companyId = newId();
      const email = `sandbox-${userId}@demo.local`;
      const hashedPassword = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);

      const createSandbox = db.transaction(() => {
        db.prepare(`
          INSERT INTO companies (id, name, country, subscription_plan, expires_at)
          VALUES (?, ?, ?, ?, datetime('now', ?))
        `).run(companyId, "VistaReal Agency", country, "premium", `+${DEMO_SANDBOX_HOURS} hours`);

        db.prepare(`
          INSERT INTO users (id, company_id, email, password, name, role, country)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(userId, companyId, email, hashedPassword, "Demo Manager", "owner", country);

        seedCompany(companyId, country);
      });
      createSandbox();

      const token = jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: `${DEMO_SANDBOX_HOURS}h` });
      res.json({
        token,
        ephemeral: true,
        user: {
          id: userId,
          name: "Demo Manager",
          role: "owner",
          company_id: companyId,
          country,
          ephemeral: true
        }
      });
    } catch (err: any) {
      console.error("Demo sandbox error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    const { email, password } = req.body;
    
    try {
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;
      if (!user) {
        return res.status(401).json({ error: "Invalid email or password" });
      }

      const isValid = await bcrypt.compare(password, user.password);
      if (!isValid) {
        return res.status(401).json({ error: "Invalid email or password" });
      }

      const expiresAt = companyExpiresAt(user.company_id);
      if (expiresAt || String(user.email || "").endsWith("@demo.local")) {
        return res.status(401).json({ error: "Invalid email or password" });
      }

      const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: "7d" });
      
      res.json({
        token,
        user: {
          id: user.id,
          name: user.name,
          role: user.role,
          company_id: user.company_id,
          country: user.country
        }
      });
    } catch (err: any) {
      console.error("Login error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/auth/me", authenticate, (req: any, res: any) => {
    res.json({ user: req.user });
  });

  // --- Health Check ---
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", db: "sqlite" });
  });

  // OpenAI & Gemini AI Proxy - Generate Text with Automatic Fallback and Local Engine
  app.post("/api/ai/generate", authenticate, async (req: any, res) => {
    try {
      const companyId = req.user?.company_id as string | undefined;
      if (!companyId) return res.status(401).json({ error: "No valid authentication token provided" });
      if (denyAiQuota(res, companyId, "generate")) return;

      const { prompt, systemInstruction } = req.body;
      
      // Attempt to use OpenAI first if configured
      if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim() !== "") {
        try {
          const openai = getOpenAI();
          const messages: any[] = [];
          if (systemInstruction) {
            messages.push({ role: "system", content: systemInstruction });
          }
          messages.push({ role: "user", content: prompt });

          const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            messages,
            temperature: 0.7,
          });

          return finishExternalAi(res, companyId, "generate", { text: response.choices[0]?.message?.content || "" });
        } catch (openaiErr: any) {
          console.warn("OpenAI generation failed or quota exceeded. Falling back to platform Gemini AI. Error:", openaiErr.message || openaiErr);
        }
      }

      // Fallback to platform-managed Gemini Model (extremely reliable, free, and robust in AI Studio environments)
      try {
        const gemini = getGemini_ai();
        const response = await gemini.models.generateContent({
          model: "gemini-3.5-flash",
          contents: prompt,
          config: {
            systemInstruction
          }
        });
        return finishExternalAi(res, companyId, "generate", { text: response.text });
      } catch (geminiErr: any) {
        console.warn("Gemini generation failed or quota exceeded. Activating local CRM generator fallback. Error:", geminiErr.message || geminiErr);
      }

      // Offline fallback: Rule-based generation of realistic descriptions and translation structures
      const isRussian = prompt.toLowerCase().includes("russian") || prompt.toLowerCase().includes("русск") || prompt.toLowerCase().includes(" в ru") || prompt.toLowerCase().includes(" в русском") || prompt.toLowerCase().includes("на русский");
      
      if (prompt.toLowerCase().includes("translate")) {
        const descMatch = prompt.match(/Description:\s*([\s\S]*)/i);
        let originalDesc = descMatch ? descMatch[1].trim() : prompt;
        
        let translated = originalDesc;
        if (isRussian) {
          translated = originalDesc
            .replace(/Beautiful cozy apartment in the heart of Vake district\. Excellent view, newly renovated, modern furniture and built-in appliances\./gi, "Красивая уютная квартира в самом сердце района Ваке. Отличный вид, новый ремонт, современная мебель и встроенная бытовая техника.")
            .replace(/Charming boutique atmosphere\. Vintage style details with a modern touch, perfect for rent or personal stays in historic area\./gi, "Очаровательная бутик-атмосфера. Детали в винтажном стиле с современным штрихом, идеально подходят для аренды или личного проживания в историческом районе.")
            .replace(/Magnificent view overlooking the city and valley\. Private heated pool, spacious landscaped garden and premium finishing\./gi, "Великолепный вид на город и долину. Частный бассейн с подогревом, просторный благоустроенный сад и отделка премиум-класса.");
            
          if (translated === originalDesc) {
            translated = `[Локальный Перевод] ` + originalDesc;
          }
        } else {
          translated = originalDesc
            .replace(/Красивая уютная квартира в самом сердце района Ваке\. Отличный вид, новый ремонт, современная мебель и встроенная бытовая техника\./gi, "Beautiful cozy apartment in the heart of Vake district. Excellent view, newly renovated, modern furniture and built-in appliances.")
            .replace(/Очаровательная бутик-атмосфера\. Детали в винтажном стиле с современным штрихом, идеально подходят для аренды или личного проживания в историческом районе\./gi, "Charming boutique atmosphere. Vintage style details with a modern touch, perfect for rent or personal stays in historic area.")
            .replace(/Великолепный вид на город и долину\. Частный бассейн с подогревом, просторный благоустроенный сад и отделка премиум-класса\./gi, "Magnificent view overlooking the city and valley. Private heated pool, spacious landscaped garden and premium finishing.");
            
          if (translated === originalDesc) {
            translated = `[Local Translation] ` + originalDesc;
          }
        }
        return res.json({ text: translated });
      }

      // Generate local realistic real-estate description when offline
      const title = prompt.match(/Title:\s*([^\n]+)/i)?.[1]?.trim() || "Apartment listing";
      const price = prompt.match(/Price:\s*([^\n]+)/i)?.[1]?.trim() || "Negotiable";
      const rooms = prompt.match(/Rooms:\s*([^\n]+)/i)?.[1]?.trim() || "2";
      const area = prompt.match(/Area:\s*([^\n]+)/i)?.[1]?.trim() || "65";
      const city = prompt.match(/City:\s*([^\n]+)/i)?.[1]?.trim() || "Tbilisi";

      let generatedDesc = "";
      if (isRussian) {
        generatedDesc = `Предлагается превосходный объект: ${title} в городе ${city}. Отличное расположение с развитой инфраструктурой вокруг. \n\nОсновные детали предложения: просторная планировка (${rooms} комн., общая площадь ${area} кв.м.), качественная качественная чистовая отделка, встроенные удобства и великолепный вид. \n\nУдобная транспортная развязка и доступность ко всем важным точкам района. Замечательное предложение по стоимости ${price}!`;
      } else {
        generatedDesc = `We are pleased to present this gorgeous listing: ${title} located in ${city}. Situated in an excellent and prime residential location. \n\nKey features include a highly comfortable and bright layout (${rooms} room(s), ${area} m² of premium space), stylish finishings and modern lifestyle amenities. \n\nIt features great accessibility to the public transit net and is offered at a very attractive price point of ${price}. Recommended for viewing!`;
      }
      
      res.json({ text: generatedDesc });

    } catch (error: any) {
      console.error("All AI services failed in generate endpoint:", error);
      res.status(500).json({ 
        error: error.message,
        code: "SERVER_ERROR"
      });
    }
  });

  // OpenAI & Gemini AI Proxy - Chat Endpoint with Automatic Fallback and Local Engine
  app.post("/api/ai/chat", authenticate, async (req: any, res: any) => {
    const { history, message, systemInstruction, tools } = req.body;
    const companyId = req.user?.company_id as string | undefined;
    if (!companyId) return res.status(401).json({ error: "No valid authentication token provided" });
    if (denyAiQuota(res, companyId, "chat")) return;

    const contents = [...(history || [])];
    const userCompanyId = companyId;
    
    if (typeof message === "string") {
      contents.push({ role: "user", parts: [{ text: message }] });
    } else {
      contents.push({ role: "user", parts: message });
    }

    // Attempt to use OpenAI first if configured
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim() !== "") {
      try {
        const openai = getOpenAI();
        const openAIMessages = convertGeminiHistoryToOpenAI(contents);
        
        if (systemInstruction) {
          openAIMessages.unshift({ role: "system", content: systemInstruction });
        }

        const openAITools = [];
        if (tools && Array.isArray(tools)) {
          for (const t of tools) {
            if (t.functionDeclarations && Array.isArray(t.functionDeclarations)) {
              for (const fd of t.functionDeclarations) {
                openAITools.push({
                  type: "function",
                  function: {
                    name: fd.name,
                    description: fd.description,
                    parameters: convertSchema(fd.parameters)
                  }
                });
              }
            }
          }
        }

        const options: any = {
          model: "gpt-4o-mini",
          messages: openAIMessages,
          temperature: 0.7,
        };

        if (openAITools.length > 0) {
          options.tools = openAITools;
        }

        const response = await openai.chat.completions.create(options);
        
        const choice = response.choices[0];
        const assistantMessage = choice?.message;
        const aiText = assistantMessage?.content || "";
        
        const parts: any[] = [];
        if (aiText) {
          parts.push({ text: aiText });
        }
        
        if (assistantMessage?.tool_calls && Array.isArray(assistantMessage.tool_calls)) {
          for (const tc of assistantMessage.tool_calls) {
            if (tc.type === "function") {
              let parsedArgs = {};
              try {
                parsedArgs = JSON.parse(tc.function.arguments || "{}");
              } catch (err) {
                console.error("Error parsing tool call arguments:", err);
              }
              parts.push({
                functionCall: {
                  name: tc.function.name,
                  args: parsedArgs
                }
              });
            }
          }
        }
        
        return finishExternalAi(res, companyId, "chat", { 
          text: aiText,
          candidates: [
            {
              content: {
                parts: parts
              }
            }
          ]
        });
      } catch (openaiErr: any) {
        console.warn("OpenAI chat failed or quota exceeded. Falling back to platform Gemini AI. Error:", openaiErr.message || openaiErr);
      }
    }

    // Fallback to platform-managed Gemini Model (including native schema layout and tools)
    try {
      const gemini = getGemini_ai();
      
      const response = await gemini.models.generateContent({ 
        model: "gemini-3.5-flash",
        contents,
        config: {
          systemInstruction,
          tools
        }
      });
      
      return finishExternalAi(res, companyId, "chat", { 
        text: response.text || "",
        candidates: response.candidates || [
          {
            content: {
              parts: [{ text: response.text || "" }]
            }
          }
        ]
      });
    } catch (geminiErr: any) {
      console.warn("Gemini chat failed or quota exceeded. Activating local CRM chatbot fallback. Error:", geminiErr.message || geminiErr);
    }

    // Interactive Local real-estate expert rule engine when all external AI channels are closed or limited
    try {
      // Get the absolute latest user instruction
      const lastContent = contents[contents.length - 1];
      let userMsg = "";
      if (lastContent) {
        if (typeof lastContent.parts === "string") {
          userMsg = lastContent.parts;
        } else if (Array.isArray(lastContent.parts)) {
          const textPart = lastContent.parts.find((p: any) => p.text);
          if (textPart) {
            userMsg = textPart.text;
          } else {
            // Check for a tool response
            const responsePart = lastContent.parts.find((p: any) => p.functionResponse);
            if (responsePart) {
              const fResponse = responsePart.functionResponse;
              const respData = fResponse.response || {};
              if (fResponse.name === "createClient" || fResponse.name === "createProperty" || fResponse.name === "createDeal") {
                return res.json({ text: respData.confirmation || respData.error || "Done." });
              } else if (fResponse.name === "searchProperties") {
                const props = respData.properties || [];
                if (props.length === 0) {
                  return res.json({
                    text: "No active property listings were found matching those exact limits. You can customize filter prices/rooms to find more listings!"
                  });
                }
                let text = `Here are the matching property listings found in our CRM:\n\n`;
                for (const p of props) {
                  text += `- **${p.title}** (${p.property_type}) in *${p.city}*, ${p.district || ''}. Price: **$${p.price.toLocaleString()}**, ${p.rooms} rooms, ${p.area} m².\n`;
                }
                text += `\nWould you like me to draft a new deal or link an active lead to one of these locations?`;
                return res.json({ text });
              } else if (fResponse.name === "searchClients") {
                const clients = respData.clients || [];
                if (clients.length === 0) {
                  return res.json({
                    text: "No clients found matching those criteria. You can register a new client profile in our CRM dynamically!"
                  });
                }
                let text = `Here are the matching clients and active leads from your agency dashboard:\n\n`;
                for (const c of clients) {
                  text += `- **${c.name}** looking in *${c.city}* (${c.district || ''}). budget: **${c.budget}**, status: **${c.status || 'New'}**, phone: ${c.phone || 'N/A'}.\n`;
                }
                text += `\nHow should we follow up with these active clients?`;
                return res.json({ text });
              }
            }
          }
        }
      }

      const textLower = userMsg.toLowerCase();

      // Heuristic 1: Greetings
      if (textLower.includes("hello") || textLower.includes("hi") || textLower.includes("привет") || textLower.includes("здравствуй") || textLower.includes("салам") || textLower.includes("начать")) {
        const greetingMsg = `Hello! I am your **VistaReal AI assistant** (Local Offline Mode). 

Even if the API quota limits are temporarily reached, my rule-based offline search engine ensures your CRM workspace keeps working smoothly!

You can run standard operations directly by typing:
1. **Search properties**: *"Search properties in Tbilisi"* or *"Поиск квартир"*
2. **Search leads/clients**: *"Find clients in Tbilisi"* or *"Найди Алекса"*
3. **Register leads**: *"Create client John Doe with phone +995..."*
4. **Draft listings**: *"Add property Modern Loft in Vake with price 100000$"*

How can I help you manage your database records today?`;
        return res.json({ text: greetingMsg });
      }

      const offlineCall = (name: string, args: Record<string, unknown>, text: string) => res.json({
        text,
        candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }]
      });

      // Heuristic 2: Register client through the same createClient tool the live model uses.
      if (/(?:добавь|добавить|создай)\s+клиент/.test(textLower) || textLower.includes("add client") || textLower.includes("create client")) {
        const nameMatch = userMsg.match(/(?:клиента|клиент|client)\s+([\p{L}][\p{L}'-]+(?:\s+[\p{L}][\p{L}'-]+)?)/u);
        const phoneMatch = userMsg.match(/(\+\d[\d\s()-]{6,}\d)/);
        const roomsMatch = userMsg.match(/(\d+)\s*(?:комнат|комн|room|спал)/i);
        const isRussian = /[а-яё]/i.test(userMsg);
        if (!phoneMatch || !roomsMatch) {
          return res.json({
            text: isRussian
              ? "Укажите телефон и сколько комнат нужно клиенту."
              : "Please provide the phone number and how many rooms the client needs."
          });
        }
        const budgetMatch = userMsg.match(/(\d[\d\s,]*)\s*(?:\$|usd|долл)/i);
        let city: string | null = null;
        if (/тбилис|tbilisi|tiflis|თბილის/i.test(userMsg)) city = "Tbilisi";
        else if (/батум|batumi|ბათუმ/i.test(userMsg)) city = "Batumi";
        else if (/ереван|yerevan|երևան|երեւան/i.test(userMsg)) city = "Yerevan";
        else if (/гюмри|gyumri|գյումրի/i.test(userMsg)) city = "Gyumri";
        else if (/алмат|алма-?ата|almaty|alma-?ata/i.test(userMsg)) city = "Almaty";
        else if (/астан|astana|нур-?султан|нұр-?сұлтан|nur-?sultan/i.test(userMsg)) city = "Astana";
        return offlineCall("createClient", {
          name: nameMatch?.[1]?.trim() || (isRussian ? "Новый клиент" : "New client"),
          phone: phoneMatch[1].replace(/\s+/g, " ").trim(),
          rooms: Number(roomsMatch[1]),
          budget: budgetMatch ? Number(budgetMatch[1].replace(/[\s,]/g, "")) : undefined,
          city,
        }, isRussian ? "Добавляю клиента." : "Adding the client.");
      }

      // Heuristic 3: Register property through createProperty.
      if (/(?:добавь|добавить|создай)\s+(?:объект|квартир)/.test(textLower) || textLower.includes("add property") || textLower.includes("create property")) {
        const addressMatch = userMsg.match(/(?:адресом|адрес|address)\s+(.+)/i);
        const isRussian = /[а-яё]/i.test(userMsg);
        if (!addressMatch) {
          return res.json({
            text: isRussian
              ? "Пожалуйста, укажите точный адрес объекта."
              : "Please provide the exact address of the property."
          });
        }
        const priceMatch = userMsg.match(/(\d[\d\s,]*)\s*(?:\$|usd|долл)/i);
        let city = "Tbilisi";
        if (/тбилис|tbilisi|tiflis|თბილის/i.test(userMsg)) city = "Tbilisi";
        else if (/батум|batumi|ბათუმ/i.test(userMsg)) city = "Batumi";
        else if (/ереван|yerevan|երևան|երեւան/i.test(userMsg)) city = "Yerevan";
        else if (/гюмри|gyumri|գյումրի/i.test(userMsg)) city = "Gyumri";
        else if (/алмат|алма-?ата|almaty|alma-?ata/i.test(userMsg)) city = "Almaty";
        else if (/астан|astana|нур-?султан|нұр-?сұлтан|nur-?sultan/i.test(userMsg)) city = "Astana";
        const address = addressMatch[1].trim().replace(/[.]+$/, "");
        return offlineCall("createProperty", {
          title: address,
          address,
          city,
          price: priceMatch ? Number(priceMatch[1].replace(/[\s,]/g, "")) : 0,
          property_type: "Apartment",
        }, isRussian ? "Добавляю объект." : "Adding the property.");
      }

      // Heuristic 3b: Register a deal through createDeal.
      if (/(?:создай|добавь|добавить)\s+сделк/.test(textLower) || textLower.includes("create deal") || textLower.includes("add deal")) {
        const lead = db.prepare("SELECT id FROM leads WHERE company_id = ? ORDER BY createdAt ASC LIMIT 1").get(userCompanyId) as { id: string } | undefined;
        const property = db.prepare("SELECT id, price FROM properties WHERE company_id = ? ORDER BY createdAt ASC LIMIT 1").get(userCompanyId) as { id: string; price: number } | undefined;
        const isRussian = /[а-яё]/i.test(userMsg);
        if (!lead || !property) {
          return res.json({
            text: isRussian
              ? "Чтобы создать сделку, нужны клиент и объект."
              : "A deal needs a client and a property."
          });
        }
        return offlineCall("createDeal", {
          lead_id: lead.id,
          property_id: property.id,
          amount: property.price || 0,
          status: "Prospect",
        }, isRussian ? "Создаю сделку." : "Creating the deal.");
      }

      const cityNeedles: [string, string][] = [
        ["tbilisi", "Tbilisi"], ["tiflis", "Tbilisi"], ["тбилис", "Tbilisi"], ["тифлис", "Tbilisi"], ["თბილის", "Tbilisi"],
        ["batumi", "Batumi"], ["батум", "Batumi"], ["ბათუმ", "Batumi"],
        ["yerevan", "Yerevan"], ["ереван", "Yerevan"], ["երևան", "Yerevan"], ["երեւան", "Yerevan"],
        ["gyumri", "Gyumri"], ["гюмри", "Gyumri"], ["գյումրի", "Gyumri"],
        ["almaty", "Almaty"], ["алмат", "Almaty"], ["алма-ата", "Almaty"], ["алма ата", "Almaty"], ["alma-ata", "Almaty"], ["alma ata", "Almaty"],
        ["astana", "Astana"], ["астан", "Astana"], ["nur-sultan", "Astana"], ["nur sultan", "Astana"], ["нур-султан", "Astana"], ["нұр-сұлтан", "Astana"],
        ["kutaisi", "Kutaisi"], ["кутаис", "Kutaisi"],
        ["rustavi", "Rustavi"], ["рустав", "Rustavi"],
      ];
      const mentionedCity = cityNeedles.find(([needle]) => textLower.includes(needle))?.[1];
      const priceMatch = textLower.match(/(?:до|\bmax\b|\bunder\b|\bless than\b|\bдешевле\b)\s*(\d+[\d\s,]*)/i);
      const maxPrice = priceMatch ? parseInt(priceMatch[1].replace(/[\s,]/g, ""), 10) : undefined;
      const housingType = /\bapartments?\b/.test(textLower) || /\bhouses?\b/.test(textLower) || /\bvillas?\b/.test(textLower)
        || /вилл/.test(textLower) || /жиль|жилой/.test(textLower) || /\bcommercial\b/.test(textLower)
        || /(?:^|[^а-яё])дом(?:а|у|е|ом)?(?:[^а-яё]|$)/.test(textLower);
      const propertyType = /\bvillas?\b/.test(textLower) || /вилл/.test(textLower) ? "House"
        : /\bhouses?\b/.test(textLower) || /(?:^|[^а-яё])дом(?:а|у|е|ом)?(?:[^а-яё]|$)/.test(textLower) ? "House"
        : /\bcommercial\b/.test(textLower) ? "Commercial"
        : /\bapartments?\b/.test(textLower) ? "Apartment"
        : undefined;

      const nameAliases: Record<string, string[]> = {
        alexander: ["alexander", "александр", "алекса", "алекс"],
        sofia: ["sofia", "софи"],
      };
      const companyLeads = db.prepare("SELECT name, city FROM leads WHERE company_id = ?").all(userCompanyId) as { name: string; city: string }[];
      const mentionedLead = companyLeads.find((lead) => {
        const first = (lead.name || "").trim().split(/\s+/)[0]?.toLowerCase() || "";
        if (!first) return false;
        const aliases = nameAliases[first] || [first];
        return aliases.some((alias) => alias.length >= 3 && textLower.includes(alias));
      });
      const wantsClient = textLower.includes("клиент") || textLower.includes("client") || /(?:^|[^\p{L}])лид/u.test(textLower) || /\bleads?\b/.test(textLower) || Boolean(mentionedLead);

      // Client search runs before property search, so «найди клиента Александра» opens the client list.
      if (wantsClient) {
        const args: Record<string, unknown> = {};
        if (mentionedCity) args.city = mentionedCity;
        return offlineCall("searchClients", args, mentionedLead
          ? `Ищу клиента ${mentionedLead.name}.`
          : "Ищу клиентов в базе.");
      }

      // Property search starts from a city, a price, or a housing type. «найди», «да» и «квартир» сами по себе поиск не открывают.
      if (mentionedCity || maxPrice != null || housingType) {
        const args: Record<string, unknown> = {};
        if (mentionedCity) args.city = mentionedCity;
        if (maxPrice != null) args.maxPrice = maxPrice;
        if (propertyType) args.propertyType = propertyType;
        return offlineCall("searchProperties", args, mentionedCity
          ? `Ищу объекты в ${mentionedCity}.`
          : "Ищу объекты по указанным условиям.");
      }

      // Generic Intelligent Local statistics fallback
      let leadsCount = 0;
      let propertiesCount = 0;
      try {
        leadsCount = (db.prepare("SELECT COUNT(*) as count FROM leads WHERE company_id = ?").get(userCompanyId) as any).count;
        propertiesCount = (db.prepare("SELECT COUNT(*) as count FROM properties WHERE company_id = ?").get(userCompanyId) as any).count;
      } catch (e) {}

      const statisticsMessage = `I am currently representing your VistaReal offline agent model. 

Your sqlite CRM database contains:
- **${leadsCount} active leads / client profiles**
- **${propertiesCount} registered properties/listings**

If you want to perform real-time workspace actions, you can write:
- *"Search listings in Tbilisi under 200,000$"*
- *"Find client Alexander"*
- *"Add client Jane Doe with phone +995..."*
- *"Generate description for a 2-room apartment"*`;

      res.json({ text: statisticsMessage });

    } catch (fallbackError: any) {
      console.error("Critical: Even offline fallback assistant failed:", fallbackError);
      res.status(500).json({ 
        error: "Server offline fallback failure. Please verify connection.",
        code: "SERVER_ERROR"
      });
    }
  });

  // --- CRM Routes ---
  app.get("/api/leads", authenticate, (req: any, res) => {
    try {
      const leads = db.prepare("SELECT * FROM leads WHERE company_id = ? ORDER BY createdAt DESC").all(req.user.company_id);
      res.json(leads);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leads", authenticate, (req: any, res) => {
    try {
      const { company_id } = req.user;
      const count = db.prepare("SELECT COUNT(*) as count FROM leads WHERE company_id = ?").get(company_id) as any;
      if (count.count >= 3) {
        return res.status(403).json({ error: "LIMIT_REACHED", message: "You have reached the limit of 3 clients in the demo version." });
      }

      const { name, phone, email, budget, city, district, rooms, status } = req.body;
      const clientName = name || "Новый клиент";
      const id = Math.random().toString(36).substring(2, 15);
      
      db.prepare(`
        INSERT INTO leads (id, company_id, name, phone, email, budget, city, district, rooms, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, 
        company_id, 
        clientName, 
        phone || null, 
        email || null, 
        parseBudget(budget),
        city || null, 
        district || null, 
        rooms != null && !isNaN(Number(rooms)) ? Number(rooms) : null, 
        status || "New"
      );
      
      res.json({ id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch("/api/leads/:id", authenticate, (req: any, res) => {
    try {
      const { status } = req.body;
      db.prepare("UPDATE leads SET status = ? WHERE id = ? AND company_id = ?")
        .run(status, req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/leads/:id", authenticate, (req: any, res) => {
    try {
      const { name, phone, email, budget, city, district, rooms, status } = req.body;
      db.prepare(`
        UPDATE leads 
        SET name = ?, phone = ?, email = ?, budget = ?, city = ?, district = ?, rooms = ?, status = ?
        WHERE id = ? AND company_id = ?
      `).run(name, phone, email, parseBudget(budget), city, district, rooms, status, req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/leads/:id", authenticate, (req: any, res) => {
    try {
      db.prepare("DELETE FROM leads WHERE id = ? AND company_id = ?")
        .run(req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/properties", authenticate, (req: any, res) => {
    try {
      const props = db.prepare("SELECT * FROM properties WHERE company_id = ?").all(req.user.company_id);
      res.json(props);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/properties", authenticate, (req: any, res) => {
    try {
      const { company_id } = req.user;
      const count = db.prepare("SELECT COUNT(*) as count FROM properties WHERE company_id = ?").get(company_id) as any;
      if (count.count >= 3) {
        return res.status(403).json({ error: "LIMIT_REACHED", message: "You have reached the limit of 3 objects in the demo version." });
      }

      const { title, description, property_type, city, district, address, price, rooms, area, lat, lng } = req.body;
      const propertyTitle = title || address || "Новый объект";
      const id = Math.random().toString(36).substring(2, 15);
      
      db.prepare(`
        INSERT INTO properties (id, company_id, title, description, property_type, city, district, address, price, rooms, area, lat, lng)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, 
        company_id, 
        propertyTitle, 
        description || "", 
        property_type || "Apartment", 
        city || "Tbilisi", 
        district || null, 
        address || null, 
        !isNaN(Number(price)) ? Number(price) : 0, 
        !isNaN(Number(rooms)) ? Number(rooms) : 0, 
        !isNaN(Number(area)) ? Number(area) : 0, 
        lat != null && !isNaN(Number(lat)) ? Number(lat) : null, 
        lng != null && !isNaN(Number(lng)) ? Number(lng) : null
      );
      
      res.json({ id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/properties/:id", authenticate, (req: any, res) => {
    try {
      const { title, description, property_type, city, district, address, price, rooms, area, lat, lng } = req.body;
      db.prepare(`
        UPDATE properties
        SET title = ?, description = ?, property_type = ?, city = ?, district = ?, address = ?, price = ?, rooms = ?, area = ?, lat = ?, lng = ?
        WHERE id = ? AND company_id = ?
      `).run(title, description, property_type, city, district, address, price, rooms, area, lat, lng, req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/properties/:id", authenticate, (req: any, res) => {
    try {
      db.prepare("DELETE FROM properties WHERE id = ? AND company_id = ?")
        .run(req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/deals", authenticate, (req: any, res) => {
    try {
      const deals = db.prepare(`
        SELECT 
          d.*,
          d.status as stage,
          l.name as lead_name,
          p.title as property_title,
          p.price as price
        FROM deals d
        LEFT JOIN leads l ON d.lead_id = l.id
        LEFT JOIN properties p ON d.property_id = p.id
        WHERE d.company_id = ?
        ORDER BY d.createdAt DESC
      `).all(req.user.company_id);
      res.json(deals);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/deals", authenticate, (req: any, res) => {
    try {
      const { company_id } = req.user;
      const count = db.prepare("SELECT COUNT(*) as count FROM deals WHERE company_id = ?").get(company_id) as any;
      if (count.count >= 3) {
        return res.status(403).json({ error: "LIMIT_REACHED", message: "You have reached the limit of 3 deals in the demo version." });
      }

      const { lead_id, property_id, amount, status } = req.body;
      const id = Math.random().toString(36).substring(2, 15);
      
      db.prepare(`
        INSERT INTO deals (id, company_id, lead_id, property_id, amount, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        id, 
        company_id, 
        lead_id || null, 
        property_id || null, 
        !isNaN(Number(amount)) ? Number(amount) : 0, 
        status || "Prospect"
      );
      
      res.json({ id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch("/api/deals/:id", authenticate, (req: any, res) => {
    try {
      const { status, amount } = req.body;
      const sets = [];
      const params = [];
      
      if (status !== undefined) {
        sets.push("status = ?");
        params.push(status);
      }
      if (amount !== undefined) {
        sets.push("amount = ?");
        params.push(amount);
      }
      
      if (sets.length === 0) {
        return res.status(400).json({ error: "No fields to update" });
      }
      
      params.push(req.params.id, req.user.company_id);
      
      db.prepare(`
        UPDATE deals 
        SET ${sets.join(", ")}
        WHERE id = ? AND company_id = ?
      `).run(...params);
      
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/deals/:id", authenticate, (req: any, res) => {
    try {
      db.prepare("DELETE FROM deals WHERE id = ? AND company_id = ?")
        .run(req.params.id, req.user.company_id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(process.cwd(), "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(process.cwd(), "dist", "index.html"));
    });
  }

  const PORT = 3000;
  const purgeTimer = setInterval(() => {
    try {
      purgeExpiredSandboxes();
    } catch (err) {
      console.error("Failed to purge expired demo sandboxes:", err);
    }
  }, 60 * 60 * 1000);
  purgeTimer.unref();

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });

  // Graceful shutdown handling for production Docker environment
  const shutdown = () => {
    console.log("Shutdown signal received. Closing server and database connections...");
    clearInterval(purgeTimer);
    server.close(() => {
      console.log("HTTP server closed.");
      try {
        db.close();
        console.log("SQLite database connection closed.");
      } catch (dbErr) {
        console.error("Error closing database connection during shutdown:", dbErr);
      }
      process.exit(0);
    });

    // Forcefully shut down after 10s if graceful shutdown gets stuck
    setTimeout(() => {
      console.error("Forceful shutdown triggered after timeout limit.");
      process.exit(1);
    }, 10000);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

startServer();
