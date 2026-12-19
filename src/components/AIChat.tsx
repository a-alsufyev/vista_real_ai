import React from "react";
import { useStore, Message } from "../store";
import { translations, fillTemplate } from "../translations";
import { canonicalCity, cityMatchesText, normalizeCity } from "../cities";
import { 
  Send, 
  Bot, 
  User, 
  Sparkles, 
  Plus, 
  Home, 
  Users,
  Loader2,
  Trash2
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import ReactMarkdown from "react-markdown";

const searchPropertiesTool: any = {
  name: "searchProperties",
  description: "Search for properties in the database based on criteria.",
  parameters: {
    type: "OBJECT",
    properties: {
      city: { type: "STRING", description: "City name in English as stored in the CRM, e.g. Tbilisi, Almaty. Users may write Алматы or Алма-Ата for Almaty." },
      maxPrice: { type: "NUMBER", description: "Maximum price in USD" },
      minRooms: { type: "NUMBER", description: "Minimum number of rooms" },
      propertyType: { type: "STRING", description: "Type of property, e.g., Apartment, House, Commercial" }
    }
  }
};

const searchClientsTool: any = {
  name: "searchClients",
  description: "Search for clients in the database based on criteria.",
  parameters: {
    type: "OBJECT",
    properties: {
      city: { type: "STRING", description: "City name in English as stored in the CRM, e.g. Tbilisi, Almaty. Users may write Алматы or Алма-Ата for Almaty." },
      maxBudget: { type: "NUMBER", description: "Maximum budget in USD" },
      status: { type: "STRING", description: "Client status, e.g., New, Contacted, Qualified, Lost" }
    }
  }
};

const createClientTool: any = {
  name: "createClient",
  description: "Create a client. Call only when the phone number and the number of rooms are already known. Never guess the room count.",
  parameters: {
    type: "OBJECT",
    properties: {
      name: { type: "STRING", description: "Client name" },
      phone: { type: "STRING", description: "Phone number" },
      email: { type: "STRING" },
      budget: { type: "NUMBER", description: "Budget in USD" },
      city: { type: "STRING" },
      district: { type: "STRING" },
      rooms: { type: "NUMBER", description: "How many rooms the client wants" },
      status: { type: "STRING" },
    },
    required: ["name", "phone", "rooms"],
  }
};

const createPropertyTool: any = {
  name: "createProperty",
  description: "Create a property listing. Call only when the address is already known. Never invent an address.",
  parameters: {
    type: "OBJECT",
    properties: {
      title: { type: "STRING" },
      description: { type: "STRING" },
      property_type: { type: "STRING", description: "Apartment, House, Villa, or Commercial" },
      city: { type: "STRING" },
      district: { type: "STRING" },
      address: { type: "STRING" },
      price: { type: "NUMBER" },
      rooms: { type: "NUMBER" },
      area: { type: "NUMBER" },
    },
    required: ["address"],
  }
};

const createDealTool: any = {
  name: "createDeal",
  description: "Create a deal between an existing client and an existing property. Find lead_id and property_id with the search tools first.",
  parameters: {
    type: "OBJECT",
    properties: {
      lead_id: { type: "STRING" },
      property_id: { type: "STRING" },
      amount: { type: "NUMBER" },
      status: { type: "STRING", description: "Prospect, Negotiation, or Closed" },
    },
    required: ["lead_id", "property_id"],
  }
};

const assistantTools = [searchPropertiesTool, searchClientsTool, createClientTool, createPropertyTool, createDealTool];

export const cleanAiText = (rawText: string): string => {
  if (!rawText) return "";
  let text = rawText;

  // 1. Remove markdown code fence markers (```json, ```)
  text = text.replace(/```(?:json)?/gi, "");

  // 2. Remove lines that contain JSON announcements or references
  // e.g.: "Вот JSON...", "Вот JSON блок...", "Вот JSON для создания...", "Here is the JSON..."
  text = text.replace(/^[ \t]*(?:[Вв]от|[Нн]иже|[Сс]генерирован|[Пп]рикрепляю|[Сс]оздан|[Дд]ержите)?[^\n]*\b(?:JSON|json)\b[^\n]*$/gim, "");
  text = text.replace(/^[ \t]*Here\s+is\s+(?:the\s+)?(?:structured\s+CRM\s+data\s+block|JSON[^\n]*|JSON\s+instruction[^\n]*).*$/gim, "");
  text = text.replace(/^[ \t]*\*(?:Please review the listing specifications[^\n]*)\*$/gim, "");

  // 4. Remove any inline sentence/clause mentioning "вот JSON..." or "JSON блок"
  text = text.replace(/(?:[Вв]от|[Нн]иже|[Сс]генерирован|[Пп]рикрепляю|[Сс]оздан|[Дд]ержите)\s*(?:структурированный|сформированный)?\s*(?:CRM\s+)?(?:JSON|json)[\w\s-]*(?:для\s+[^\n.:!?]+)?[:.!?]?/gi, "");

  // 5. Standalone JSON word or leftovers
  text = text.replace(/^[ \t]*(?:JSON|json)\s*[:.-]?[ \t]*$/gim, "");

  // 6. Clean dangling colons or punctuation left over from removed "Вот JSON:"
  text = text.replace(/:\s*$/gm, "");

  // 6b. Remove second phrase like "Вот доступные объекты" or similar
  text = text.replace(/(?:[Вв]от|[Нн]иже)?\s*(?:доступные|подходящие)\s*(?:объекты|варианты)[:.!?]?\s*$/gim, "");

  // 7. Collapse empty lines
  text = text
    .split("\n")
    .map(line => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
};

export default function AIChat() {
  const { language, token, user, messages, setMessages, clearMessages } = useStore();
  const t = translations[language as keyof typeof translations] || translations.en;
  const currentCountry = user?.country || "Georgia";
  
  const SYSTEM_INSTRUCTION = `
    You are an AI assistant for a Real Estate CRM in ${currentCountry}.
    You help agents manage clients and properties in ${currentCountry}.
    Search and create records only by calling the provided tools. Never place JSON, code, or tool arguments in the text the user reads.
    To add a client, call createClient only when the phone number and the room count are known. If the room count is missing, ask how many rooms the client needs and do not call the tool. Never assume 1 room.
    To add a property, call createProperty only when the address is known. If it is missing, ask for the address and do not call the tool.
    To create a deal, call createDeal. lead_id and property_id are required. Look them up with searchClients and searchProperties. If several matches are plausible, ask which one to use. If the user simply asks to create a deal and does not choose, use the first client and the first property.
    Extract price, budget, rooms, area, and amount from the message. Do not leave a stated number as 0.
    If the city is missing, pass null instead of guessing.
    Database city names are English: Tbilisi, Batumi, Yerevan, Gyumri, Astana, Almaty. Users may write the same city in Russian, Georgian, Armenian, or Kazakh, or use an older name such as Алматы or Алма-Ата for Almaty, or Нур-Султан for Astana. Always pass the English city name to search and create tools.
    Confirm a completed action in one short friendly sentence. Do not mention tools, JSON, or code.
    Always be professional and helpful. Support English, Russian, and local languages.
    When presenting search results to the user, format them nicely using Markdown lists.
  `;
  const [input, setInput] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<{ code: string, message?: string, retryAfter?: number } | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);
  const [retryCountdown, setRetryCountdown] = React.useState<number | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    let timer: any;
    if (retryCountdown !== null && retryCountdown > 0) {
      timer = setTimeout(() => setRetryCountdown(retryCountdown - 1), 1000);
    } else if (retryCountdown === 0) {
      setRetryCountdown(null);
      setError(null);
    }
    return () => clearTimeout(timer);
  }, [retryCountdown]);

  const getDistanceInfo = async (lat: number, lng: number, city: string) => {
    const landmarks: any = {
      Tbilisi: {
        center: { name: "Freedom Square (City Center)", coords: [41.6934, 44.8015], profile: "driving" },
        airport: { name: "Tbilisi International Airport", coords: [41.6691, 44.9547], profile: "driving" },
        station: { name: "Tbilisi Central Railway Station", coords: [41.7208, 44.7986], profile: "driving" },
      },
      Batumi: {
        center: { name: "Europe Square (City Center)", coords: [41.6511, 41.6363], profile: "driving" },
        airport: { name: "Batumi International Airport", coords: [41.5996, 41.5941], profile: "driving" },
        station: { name: "Batumi Central Railway Station", coords: [41.6588, 41.6775], profile: "driving" },
        sea: { name: "the Black Sea Coast", coords: [41.649, 41.625], profile: "walking" }
      },
      Yerevan: {
        center: { name: "Republic Square (City Center)", coords: [40.1776, 44.5126], profile: "driving" },
        airport: { name: "Zvartnots International Airport", coords: [40.1473, 44.3959], profile: "driving" },
        station: { name: "Yerevan Railway Station", coords: [40.1553, 44.5085], profile: "driving" },
      },
      Gyumri: {
        center: { name: "Vardanants Square (City Center)", coords: [40.7853, 43.8419], profile: "driving" },
        airport: { name: "Shirak International Airport", coords: [40.7517, 43.8583], profile: "driving" },
      },
      Astana: {
        center: { name: "Bayterek Tower (City Center)", coords: [51.1283, 71.4305], profile: "driving" },
        airport: { name: "Nursultan Nazarbayev International Airport", coords: [51.0222, 71.4669], profile: "driving" },
        station: { name: "Nur-Sultan-1 Railway Station", coords: [51.1969, 71.3995], profile: "driving" },
      },
      Almaty: {
        center: { name: "Republic Square (City Center)", coords: [43.2384, 76.9455], profile: "driving" },
        airport: { name: "Almaty International Airport", coords: [43.3448, 77.0142], profile: "driving" },
        station: { name: "Almaty-2 Railway Station", coords: [43.2737, 76.9392], profile: "driving" },
      }
    };

    const cityLandmarks = landmarks[city] || landmarks.Tbilisi;
    const results: string[] = [];

    try {
      for (const [key, landmark] of Object.entries(cityLandmarks) as [string, any][]) {
        const [tLat, tLng] = landmark.coords;
        const profile = landmark.profile || "driving";
        
        const res = await fetch(`https://router.project-osrm.org/route/v1/${profile}/${lng},${lat};${tLng},${tLat}?overview=false`);
        const data = await res.json();
        
        if (data.routes && data.routes[0]) {
          const route = data.routes[0];
          const km = (route.distance / 1000).toFixed(1);
          const mins = Math.round(route.duration / 60);
          const transportMode = profile === "driving" ? "by car" : "walking";
          results.push(`- Distance to ${landmark.name}: ${km} km (~${mins} mins ${transportMode})`);
        }
      }

      if (city === "Tbilisi") {
        const metroRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=subway+station+near+${lat},${lng}&limit=3`, {
          headers: { 'User-Agent': 'VistaRealCRM/1.0' }
        });
        const metroData = await metroRes.json();
        
        if (metroData && metroData.length > 0) {
          const station = metroData[0];
          const mLat = station.lat;
          const mLng = station.lon;
          const mName = station.display_name.split(',')[0].replace("метро ", "").replace("Metro ", "");
          
          const walkRes = await fetch(`https://router.project-osrm.org/route/v1/walking/${lng},${lat};${mLng},${mLat}?overview=false`);
          const walkData = await walkRes.json();
          
          if (walkData.routes && walkData.routes[0]) {
            const route = walkData.routes[0];
            const km = (route.distance / 1000).toFixed(1);
            const mins = Math.round(route.duration / 60);
            
            if (Number(km) > 2.0) {
              const driveRes = await fetch(`https://router.project-osrm.org/route/v1/driving/${lng},${lat};${mLng},${mLat}?overview=false`);
              const driveData = await driveRes.json();
              if (driveData.routes && driveData.routes[0]) {
                const dKm = (driveData.routes[0].distance / 1000).toFixed(1);
                const dMins = Math.round(driveData.routes[0].duration / 60);
                results.push(`- Nearest Metro Station "${mName}": ${dKm} km (~${dMins} mins by car/transport)`);
              }
            } else {
              results.push(`- Nearest Metro Station "${mName}": ${km} km (~${mins} mins walking)`);
            }
          }
        }
      }
    } catch (err) {
      console.error("Error fetching distances:", err);
    }

    return results.join('\n');
  };

  const generateDescription = async (prop: any) => {
    const currentCountry = user?.country || "Georgia";
    try {
      let distanceText = "";
      if (prop.lat && prop.lng) {
        distanceText = await getDistanceInfo(Number(prop.lat), Number(prop.lng), prop.city || (currentCountry === "Armenia" ? "Yerevan" : currentCountry === "Kazakhstan" ? "Astana" : "Tbilisi"));
      }

      const prompt = `
        Generate a professional real estate description for a property in ${user?.country || "Georgia"}.
        Details:
        - Title: ${prop.title}
        - Type: ${prop.property_type || "Apartment"}
        - Price: $${prop.price}
        - City: ${prop.city}
        - District: ${prop.district}
        - Address: ${prop.address}
        - Rooms: ${prop.rooms}
        - Area: ${prop.area} m²
        
        Location Context (IMPORTANT: Include these distances in the description):
        ${distanceText || "No distance data available, focus on general location."}
        
        The description should be attractive for potential buyers/tenants. 
        Write it in ${language === 'en' ? 'English' : language === 'ru' ? 'Russian' : (language === 'ka' ? 'Georgian' : language === 'hy' ? 'Armenian' : 'Kazakh')}.
        Keep it concise but informative (around 2-3 paragraphs).
        Include the distance information naturally in the text.
        Do not include any placeholders.
      `;

      const response = await fetch("/api/ai/generate", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ prompt })
      });
      const data = await response.json();

      return data.text?.trim() || "";
    } catch (err) {
      console.error("AI Generation error:", err);
      return "";
    }
  };

  React.useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const ask = (key: keyof typeof translations.en, values?: Record<string, string>) =>
    fillTemplate(t[key], values || {});

  const preparePropertyCreate = async (raw: any): Promise<{ ok: true; data: any } | { ok: false; message: string }> => {
    const data: any = {
      title: raw.title || raw.address || t.new_property_fallback,
      description: raw.description || "",
      property_type: raw.property_type || "Apartment",
      city: canonicalCity(raw.city) || raw.city || null,
      district: raw.district || null,
      address: raw.address || "",
      price: Number(raw.price) || 0,
      rooms: Number(raw.rooms) || 0,
      area: Number(raw.area) || 0,
    };
    if (!data.address) {
      return {
        ok: false,
        message: ask("need_address"),
      };
    }

    try {
      const countryCodeMap: Record<string, string> = { Georgia: "ge", Armenia: "am", Kazakhstan: "kz" };
      const country = user?.country || "Georgia";
      const code = countryCodeMap[country] || "ge";
      const city = data.city;
      const query = `${data.address}, ${data.district ? data.district + ", " : ""}${city ? city + ", " : ""}${country}`;
      const geoRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&countrycodes=${code}&limit=10&addressdetails=1`, {
        headers: { "User-Agent": "VistaRealCRM/1.0" },
      });
      const geoData = await geoRes.json();
      if (!geoData?.length) {
        return {
          ok: false,
          message: ask("address_not_found", {
            address: data.address,
            city: city ? fillTemplate(t.in_city, { city }) : "",
          }),
        };
      }

      const cityNameOf = (item: any) =>
        item.address?.city || item.address?.town || item.address?.village || item.address?.city_district || item.address?.municipality || item.address?.suburb;

      if (!city) {
        const cityResults: { name: string; item: any }[] = [];
        const seen = new Set<string>();
        for (const item of geoData) {
          const cityName = cityNameOf(item);
          if (cityName && !seen.has(cityName)) {
            seen.add(cityName);
            cityResults.push({ name: cityName, item });
          }
        }
        if (cityResults.length > 1) {
          const options = cityResults.map((entry) => `- ${entry.name}, ${data.address}`).join("\n");
          return {
            ok: false,
            message: ask("address_multi_city", { options }),
          };
        }
        if (cityResults.length !== 1) {
          return {
            ok: false,
            message: ask("address_city_unknown", { address: data.address }),
          };
        }
        data.city = canonicalCity(cityResults[0].name) || cityResults[0].name;
        data.lat = cityResults[0].item.lat;
        data.lng = cityResults[0].item.lon;
      } else {
        const cityName = canonicalCity(String(city)) || String(city);
        const filtered = geoData.filter((item: any) => {
          const cityNameOfItem = cityNameOf(item) || "";
          return cityMatchesText(item.display_name || "", cityName) || cityMatchesText(cityNameOfItem, cityName);
        });
        const result = filtered[0] || geoData[0];
        const resultCity = cityNameOf(result) || "";
        if (!cityMatchesText(result.display_name || "", cityName) && !cityMatchesText(resultCity, cityName)) {
          return {
            ok: false,
            message: ask("address_wrong_city", { city: String(city) }),
          };
        }
        data.city = cityName;
        data.lat = result.lat;
        data.lng = result.lon;
      }

      data.description = data.description || await generateDescription(data);
      return { ok: true, data };
    } catch (err) {
      console.error("Geocoding error in AI Chat:", err);
      return {
        ok: false,
        message: ask("address_verify_failed"),
      };
    }
  };

  const executeAssistantCall = async (call: any): Promise<{ response: any; action?: any }> => {
    const args = call.args || {};
    if (call.name === "searchProperties") {
      const apiRes = await fetch("/api/properties", { headers: { Authorization: `Bearer ${token}` } });
      let props = await apiRes.json().catch(() => []);
      if (!Array.isArray(props)) props = [];
      if (args.city) props = props.filter((property: any) => normalizeCity(property.city) === normalizeCity(args.city));
      if (args.maxPrice) props = props.filter((property: any) => property.price <= args.maxPrice);
      if (args.minRooms) props = props.filter((property: any) => property.rooms >= args.minRooms);
      return { response: { properties: props.slice(0, 5) } };
    }

    if (call.name === "searchClients") {
      const apiRes = await fetch("/api/leads", { headers: { Authorization: `Bearer ${token}` } });
      let clients = await apiRes.json().catch(() => []);
      if (!Array.isArray(clients)) clients = [];
      if (args.city) clients = clients.filter((lead: any) => normalizeCity(lead.city) === normalizeCity(args.city));
      if (args.maxBudget != null && args.maxBudget !== "") {
        const maxBudget = Number(args.maxBudget);
        clients = clients.filter((lead: any) => {
          const budget = Number(lead.budget);
          return Number.isFinite(budget) && budget <= maxBudget;
        });
      }
      return { response: { clients: clients.slice(0, 5) } };
    }

    const postRecord = async (path: string, body: any, type: "CREATE_CLIENT" | "CREATE_PROPERTY" | "CREATE_DEAL", confirmation: string) => {
      const apiRes = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const payload = await apiRes.json().catch(() => ({}));
      if (apiRes.status === 401) {
        useStore.getState().logout();
        return { response: { ok: false, error: "Unauthorized" } };
      }
      if (apiRes.status === 403 && payload.error === "LIMIT_REACHED") {
        const message = (translations[language as keyof typeof translations] as any)?.demo_limit_reached || payload.message;
        return { response: { ok: false, error: message, confirmation: message } };
      }
      if (!apiRes.ok) {
        const message = payload.message || payload.error || "Could not save the record.";
        return { response: { ok: false, error: message, confirmation: message } };
      }
      return {
        response: { ok: true, id: payload.id, confirmation },
        action: { type, data: { ...body, id: payload.id } },
      };
    };

    if (call.name === "createClient") {
      const rooms = Number(args.rooms);
      if (!args.phone || !rooms) {
        const message = ask("need_phone_rooms");
        return { response: { ok: false, error: message, confirmation: message } };
      }
      const name = args.name || t.new_client_fallback;
      return postRecord("/api/leads", {
        name,
        phone: args.phone,
        email: args.email || null,
        budget: args.budget ?? null,
        city: canonicalCity(args.city) || args.city || null,
        district: args.district || null,
        rooms,
        status: args.status || "New",
      }, "CREATE_CLIENT", ask("client_created_msg", { name }));
    }

    if (call.name === "createProperty") {
      const prepared = await preparePropertyCreate(args);
      if (!prepared.ok) return { response: { ok: false, error: prepared.message, confirmation: prepared.message } };
      const title = prepared.data.title;
      return postRecord(
        "/api/properties",
        prepared.data,
        "CREATE_PROPERTY",
        ask("property_added_msg", { title })
      );
    }

    if (call.name === "createDeal") {
      if (!args.lead_id || !args.property_id) {
        const message = ask("deal_needs_both");
        return { response: { ok: false, error: message, confirmation: message } };
      }
      return postRecord("/api/deals", {
        lead_id: args.lead_id,
        property_id: args.property_id,
        amount: Number(args.amount) || 0,
        status: args.status || "Prospect",
      }, "CREATE_DEAL", ask("deal_created_msg"));
    }

    return { response: { ok: false, error: `Unknown tool ${call.name}` } };
  };

  const handleSend = async () => {
    if (!input.trim() || loading) return;

    const userMsg: Message = { role: "user", parts: [{ text: input }] };
    let newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setInput("");
    setLoading(true);

    setError(null);
    try {
      let currentHistory = newMessages.map(m => ({ role: m.role, parts: m.parts }));
      
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          history: currentHistory.slice(0, -1),
          message: input,
          systemInstruction: SYSTEM_INSTRUCTION,
          tools: [{ functionDeclarations: assistantTools }]
        })
      });

      let data = await res.json();
      if (res.status === 429) {
        const retrySecs = data.retryAfter ? parseInt(data.retryAfter) : 30;
        setError({ code: "QUOTA_EXCEEDED", retryAfter: retrySecs });
        setRetryCountdown(retrySecs);
        throw new Error(data.error || "AI limit reached");
      }
      if (data.error) throw new Error(data.error);

      let action: any = null;
      while (data.candidates?.[0]?.content?.parts?.some((p: any) => p.functionCall)) {
        const parts = data.candidates[0].content.parts;
        const modelCallMsg: Message = {
          role: "model",
          parts: parts,
          isHidden: true
        };
        newMessages.push(modelCallMsg);
        currentHistory.push({ role: "model", parts: parts });

        const functionResponses = [];
        const functionCalls = parts.filter((p: any) => p.functionCall).map((p: any) => p.functionCall);

        for (const call of functionCalls) {
          const result = await executeAssistantCall(call);
          if (result.action) action = result.action;
          functionResponses.push({
            functionResponse: { name: call.name, response: result.response }
          });
        }

        const userResponseMsg: Message = { role: "user", parts: functionResponses, isHidden: true };
        newMessages.push(userResponseMsg);
        currentHistory.push({ role: "user", parts: functionResponses });

        const nextRes = await fetch("/api/ai/chat", {
          method: "POST",
          headers: { 
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            history: currentHistory.slice(0, -1),
            message: functionResponses, // Actually the chat expects the last message as a string or parts
            systemInstruction: SYSTEM_INSTRUCTION,
            tools: [{ functionDeclarations: assistantTools }]
          })
        });
        data = await nextRes.json();
      }

      let aiText = cleanAiText(data.text || "");
      if (!aiText && action) {
        const name = action.data?.name ? ` ${action.data.name}` : "";
        const title = action.data?.title || "";
        aiText = action.type === "CREATE_CLIENT"
          ? ask("client_created_msg", { name: name.trim() })
          : action.type === "CREATE_PROPERTY"
            ? ask("property_added_msg", { title })
            : ask("deal_created_msg");
      }

      aiText = cleanAiText(aiText);

      const modelMsg: Message = { 
        role: "model", 
        parts: [{ text: aiText }],
        type: action?.type,
        data: action?.data
      };
      newMessages.push(modelMsg);
      setMessages([...newMessages]);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const { setActiveTab, setPendingEntity } = useStore();

  const handleActionClick = (msg: Message) => {
    if (!msg.type) return;
    
    let tab = "";
    let entityType = "";
    
    if (msg.type === "CREATE_CLIENT") {
      tab = "leads";
      entityType = "client";
    } else if (msg.type === "CREATE_PROPERTY") {
      tab = "properties";
      entityType = "property";
    } else if (msg.type === "CREATE_DEAL") {
      tab = "deals";
      entityType = "deal";
    }
    
    if (tab) {
      // Set pending entity if ID exists
      if (msg.data?.id) {
        setPendingEntity({ type: entityType, id: msg.data.id });
      }
      // Always switch tab so user sees something happened
      setActiveTab(tab);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-180px)] bg-white rounded-2xl border border-[#E5E7EB] overflow-hidden shadow-sm">
      <div className="p-4 border-b border-[#E5E7EB] bg-[#F9FAFB] flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#10B981] flex items-center justify-center text-white shadow-lg shadow-[#10B981]/20">
            <Bot size={24} />
          </div>
          <div>
            <div className="font-bold text-[#111827]">VistaReal AI</div>
            <div className="flex items-center gap-1.5 text-xs text-[#10B981] font-bold uppercase tracking-wider">
              <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" />
              {t.online}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <button 
              onClick={() => setShowDeleteConfirm(true)}
              className="p-2 text-[#9CA3AF] hover:text-red-500 hover:bg-red-50 rounded-lg transition-all"
              title={t.clear_chat}
            >
              <Trash2 size={20} />
            </button>
          )}
          <button className="p-2 text-[#9CA3AF] hover:text-[#111827] hover:bg-[#F3F4F6] rounded-lg transition-all">
            <Sparkles size={20} />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-6 space-y-6 scroll-smooth">
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-4">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-[#10B981] flex items-center justify-center mb-2">
              <Bot size={32} />
            </div>
            <h3 className="text-xl font-bold text-[#111827]">{t.ai_welcome}</h3>
            <p className="text-[#6B7280] text-sm leading-relaxed">
              {t.ai_welcome_detail}
            </p>
          </div>
        )}

        {messages.filter(m => !m.isHidden).map((msg, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className={`flex gap-4 ${msg.role === "user" ? "flex-row-reverse" : ""}`}
          >
            <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
              msg.role === "user" ? "bg-blue-100 text-blue-600" : "bg-emerald-100 text-emerald-600"
            }`}>
              {msg.role === "user" ? <User size={18} /> : <Bot size={18} />}
            </div>
            <div className={`max-w-[80%] space-y-3 ${msg.role === "user" ? "items-end" : ""}`}>
              <div className={`p-4 rounded-2xl text-sm leading-relaxed shadow-sm ${
                msg.role === "user" 
                  ? "bg-[#111827] text-white rounded-tr-none" 
                  : "bg-[#F3F4F6] text-[#111827] rounded-tl-none"
              }`}>
                {msg.role === "user" ? (
                  msg.parts[0]?.text
                ) : (
                  <div className="prose prose-sm prose-emerald max-w-none">
                    <ReactMarkdown>{cleanAiText(msg.parts[0]?.text || "")}</ReactMarkdown>
                  </div>
                )}
              </div>

              {msg.type && (
                <motion.div 
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  onClick={() => handleActionClick(msg)}
                  whileHover={{ scale: 1.01, backgroundColor: "rgb(240, 253, 244)" }}
                  whileTap={{ scale: 0.98 }}
                  className="p-4 bg-white border border-[#10B981] rounded-2xl shadow-lg shadow-emerald-100/50 flex items-center gap-4 cursor-pointer transition-colors"
                >
                  <div className={`p-3 rounded-xl ${msg.type === "CREATE_CLIENT" ? "bg-blue-50 text-blue-600" : msg.type === "CREATE_DEAL" ? "bg-amber-50 text-amber-600" : "bg-emerald-50 text-emerald-600"}`}>
                    {msg.type === "CREATE_CLIENT" ? <Users size={20} /> : msg.type === "CREATE_DEAL" ? <Sparkles size={20} /> : <Home size={20} />}
                  </div>
                  <div className="flex-1">
                    <div className="text-xs font-bold text-[#10B981] uppercase tracking-wider mb-0.5">
                      {msg.type === "CREATE_CLIENT" ? t.client_created : 
                       msg.type === "CREATE_DEAL" ? t.deal_created :
                       t.property_created}
                    </div>
                    <div className="text-sm font-bold text-[#111827]">
                      {msg.data?.name || msg.data?.title || fillTemplate(t.amount_label, { amount: msg.data?.amount?.toLocaleString() || "0" })}
                    </div>
                  </div>
                  {msg.data?.city && (
                    <div className="text-xs font-bold text-[#6B7280] bg-[#F3F4F6] px-2 py-1 rounded-lg">
                      {msg.data?.city}
                    </div>
                  )}
                </motion.div>
              )}
            </div>
          </motion.div>
        ))}

        {loading && (
          <div className="flex gap-4">
            <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
              <Bot size={18} />
            </div>
            <div className="bg-[#F3F4F6] px-4 py-3 rounded-2xl rounded-tl-none flex items-center gap-2">
              <Loader2 size={16} className="animate-spin text-[#10B981]" />
              <span className="text-xs font-bold text-[#6B7280] uppercase tracking-wider">{t.ai_thinking}</span>
            </div>
          </div>
        )}
      </div>

      <div className="p-4 bg-white border-t border-[#E5E7EB]">
        {error?.code === "QUOTA_EXCEEDED" && (
          <motion.div 
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between gap-3 shadow-sm"
          >
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-amber-800 text-xs font-bold">
                <Sparkles size={16} className="text-amber-500" />
                {t.ai_limit}
                {retryCountdown !== null && (
                  <span className="text-[#6B7280] font-normal">
                    {fillTemplate(t.retry_in, { count: String(retryCountdown) })}
                  </span>
                )}
              </div>
              <div className="text-[10px] text-amber-700 font-medium">
                {t.ai_own_key}
              </div>
            </div>
            <button 
              onClick={() => {
                // Agent will explain how to add API key
                console.log("User wants to upgrade AI");
                setError({ code: "UPGRADE_REQUESTED" });
              }}
              className="px-3 py-2 bg-amber-500 text-white rounded-lg text-[10px] font-bold hover:bg-amber-600 transition-colors uppercase tracking-wider shrink-0"
            >
              {t.upgrade}
            </button>
          </motion.div>
        )}
        <div className="relative flex items-center">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSend()}
            placeholder={t.ai_placeholder}
            className="w-full bg-[#F9FAFB] border-[#E5E7EB] rounded-2xl pl-6 pr-14 py-4 text-sm font-medium focus:ring-2 focus:ring-[#10B981] focus:border-transparent transition-all"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || loading}
            className="absolute right-2 p-3 bg-[#10B981] text-white rounded-xl shadow-lg shadow-[#10B981]/20 hover:bg-[#059669] disabled:opacity-50 disabled:shadow-none transition-all"
          >
            <Send size={20} />
          </button>
        </div>
      </div>

      <AnimatePresence>
        {showDeleteConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowDeleteConfirm(false)}
              className="absolute inset-0 bg-[#111827]/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative bg-white rounded-3xl shadow-2xl w-full max-w-sm p-8 text-center"
            >
              <div className="w-16 h-16 bg-red-50 text-red-500 rounded-2xl flex items-center justify-center mx-auto mb-4">
                <Trash2 size={32} />
              </div>
              <h3 className="text-xl font-bold text-[#111827] mb-2">
                {t.clear_history}
              </h3>
              <p className="text-[#6B7280] mb-8 font-medium">
                {t.clear_history_text}
              </p>
              
              <div className="flex gap-3">
                <button 
                  onClick={() => setShowDeleteConfirm(false)}
                  className="flex-1 px-6 py-3 border border-[#E5E7EB] text-[#374151] rounded-xl font-bold hover:bg-[#F9FAFB] transition-all"
                >
                  {t.cancel}
                </button>
                <button 
                  onClick={() => {
                    clearMessages();
                    setShowDeleteConfirm(false);
                  }}
                  className="flex-1 px-6 py-3 bg-red-500 text-white rounded-xl font-bold hover:bg-red-600 transition-all shadow-lg shadow-red-100"
                >
                  {t.delete}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
