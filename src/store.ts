import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

interface User {
  id: string;
  name: string;
  role: string;
  company_id: string;
  country: string;
  ephemeral?: boolean;
}

export interface Message {
  role: "user" | "model";
  parts: any[];
  type?: "CREATE_CLIENT" | "CREATE_PROPERTY" | "CREATE_DEAL";
  data?: any;
  isHidden?: boolean;
}

interface AppState {
  token: string | null;
  user: User | null;
  ephemeral: boolean;
  language: "en" | "ru" | "ka" | "hy" | "kk";
  messages: Message[];
  activeTab: string;
  pendingEntity: { type: string; id: string | number } | null;
  setAuth: (token: string, user: User, ephemeral?: boolean) => void;
  logout: () => void;
  setLanguage: (lang: "en" | "ru" | "ka" | "hy" | "kk") => void;
  setMessages: (messages: Message[]) => void;
  clearMessages: () => void;
  setActiveTab: (tab: string) => void;
  setPendingEntity: (entity: { type: string; id: string | number } | null) => void;
}

const STORAGE_KEY = "vistareal-storage";
const LEGACY_STORAGE_KEY = "georeal-storage";
const DEMO_SESSION_KEY = "georeal-demo-session";

function migrateLegacyStorage() {
  if (typeof localStorage === "undefined") return;
  if (localStorage.getItem(STORAGE_KEY)) return;
  const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (!legacy) return;
  localStorage.setItem(STORAGE_KEY, legacy);
  localStorage.removeItem(LEGACY_STORAGE_KEY);
}

function readSavedAccount(): { token: string | null; user: User | null; messages: Message[] } {
  try {
    migrateLegacyStorage();
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { token: null, user: null, messages: [] };
    const parsed = JSON.parse(raw);
    const state = parsed.state || {};
    if (state.ephemeral) return { token: null, user: null, messages: [] };
    return {
      token: state.token ?? null,
      user: state.user ?? null,
      messages: Array.isArray(state.messages) ? state.messages : [],
    };
  } catch {
    return { token: null, user: null, messages: [] };
  }
}

const splitStorage: StateStorage = {
  getItem: (name) => {
    migrateLegacyStorage();
    const raw = localStorage.getItem(name);
    let parsed: { state: Record<string, unknown>; version?: number };
    try {
      parsed = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    } catch {
      parsed = { state: {}, version: 0 };
    }
    if (!parsed.state) parsed.state = {};
    parsed.state.ephemeral = false;

    const demoRaw = sessionStorage.getItem(DEMO_SESSION_KEY);
    if (demoRaw) {
      try {
        const demo = JSON.parse(demoRaw);
        if (demo.token) {
          parsed.state.token = demo.token;
          parsed.state.user = demo.user;
          parsed.state.ephemeral = true;
        }
      } catch {
        sessionStorage.removeItem(DEMO_SESSION_KEY);
      }
    }

    return JSON.stringify(parsed);
  },
  setItem: (name, value) => {
    const parsed = JSON.parse(value);
    const state = parsed.state || {};

    if (state.ephemeral && state.token) {
      sessionStorage.setItem(DEMO_SESSION_KEY, JSON.stringify({
        token: state.token,
        user: state.user,
      }));

      let existingState: Record<string, unknown> = {};
      let version = parsed.version;
      const existingRaw = localStorage.getItem(name);
      if (existingRaw) {
        try {
          const existing = JSON.parse(existingRaw);
          existingState = existing.state || {};
          version = existing.version ?? version;
        } catch {
          existingState = {};
        }
      }

      localStorage.setItem(name, JSON.stringify({
        version,
        state: {
          ...existingState,
          language: state.language ?? existingState.language,
          ephemeral: false,
        },
      }));
      return;
    }

    sessionStorage.removeItem(DEMO_SESSION_KEY);
    localStorage.setItem(name, JSON.stringify({
      ...parsed,
      state: { ...state, ephemeral: false },
    }));
  },
  removeItem: (name) => {
    localStorage.removeItem(name);
    sessionStorage.removeItem(DEMO_SESSION_KEY);
  },
};

export const useStore = create<AppState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      ephemeral: false,
      language: "en",
      messages: [],
      activeTab: "dashboard",
      pendingEntity: null,
      setAuth: (token, user, ephemeral = false) => set({
        token,
        user,
        ephemeral: ephemeral || !!user.ephemeral,
      }),
      logout: () => set((state) => {
        if (state.ephemeral) {
          const saved = readSavedAccount();
          return {
            token: saved.token,
            user: saved.user,
            ephemeral: false,
            messages: saved.messages,
            activeTab: "dashboard",
            pendingEntity: null,
          };
        }
        return {
          token: null,
          user: null,
          ephemeral: false,
          messages: [],
          activeTab: "dashboard",
          pendingEntity: null,
        };
      }),
      setLanguage: (language) => set({ language }),
      setMessages: (messages) => set({ messages }),
      clearMessages: () => set({ messages: [] }),
      setActiveTab: (activeTab) => set({ activeTab }),
      setPendingEntity: (pendingEntity) => set({ pendingEntity }),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => splitStorage),
    }
  )
);
