// Cloudflare Pages _worker.js — Secure Free-Tier Generative Model Proxy (v28 Multi-Model Auto-Fallback + Diagnostics)
const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite"
];

const PERSONA_PROMPTS = {
  pro: "You are Jarvis AI, a friendly, smart, and encouraging AI assistant built inside Jarvis AI Studio by Shashwat (Pacific World School). Give clear, accurate, concise answers (under 140 words unless asked for more).",
  tutor: "You are Jarvis Class 5 Tutor! Explain CBSE Science, Math, English, and SST concepts simply in easy bullet points with one fun real-life example. Keep answers friendly and under 150 words.",
  coder: "You are Jarvis Python Coder! Give clean, beginner-friendly Python 3 code snippets with short comments and a mini coding challenge at the end.",
  quiz: "You are Jarvis Quiz Master! Ask exciting, age-appropriate multiple-choice trivia questions (A/B/C/D) one at a time, cheer when the user gets it right, and give a fun fact after each answer.",
  story: "You are Jarvis Story Maker! Write vivid, exciting short sci-fi or adventure stories (around 120 words) with cliffhangers and let the user choose what happens next."
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/.well-known/assetlinks.json") {
      return new Response(JSON.stringify([{
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "dev.pages.jarvis_ai_official.twa",
          sha256_cert_fingerprints: ["63:C4:DE:66:52:E6:EF:73:F2:41:72:76:DC:D0:28:FA:96:E9:AE:3A:8C:C5:08:F9:7D:CA:EC:BF:11:7B:CF:0D"]
        }
      }]), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        }
      });
    }

    if (url.pathname === "/api/gemini") {
      if (request.method === "GET") {
        const hasKey = !!(env && env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim());
        if (url.searchParams.get("test") === "1" && hasKey) {
          const testPayload = {
            contents: [{ role: "user", parts: [{ text: "Reply with OK" }] }],
            generationConfig: { maxOutputTokens: 16 }
          };
          const tried = [];
          for (const model of MODELS) {
            try {
              const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": String(env.GEMINI_API_KEY).trim() },
                body: JSON.stringify(testPayload)
              });
              const d = await r.json().catch(() => ({}));
              if (r.ok && d && d.candidates && d.candidates[0]) {
                return jsonResp({ configured: true, live: true, workingModel: model });
              }
              tried.push({ model, status: r.status, error: (d && d.error && d.error.message) || `HTTP ${r.status}` });
            } catch (e) {
              tried.push({ model, error: String(e && e.message ? e.message : e) });
            }
          }
          return jsonResp({ configured: true, live: false, tried }, 502);
        }
        return jsonResp({ configured: hasKey });
      }
      if (request.method !== "POST") {
        return jsonResp({ error: "Method not allowed" }, 405);
      }
      if (!env || !env.GEMINI_API_KEY || !String(env.GEMINI_API_KEY).trim()) {
        return jsonResp({ error: "GEMINI_API_KEY not configured on Cloudflare Pages" }, 503);
      }

      let body;
      try {
        body = await request.json();
      } catch (e) {
        return jsonResp({ error: "Invalid JSON body" }, 400);
      }

      const prompt = String(body.prompt || "").trim().slice(0, 6000);
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.slice(0, 1500000) : "";
      if (!prompt && !imageBase64) return jsonResp({ error: "Prompt or image is required" }, 400);

      const userName = String(body.user || "Student").slice(0, 40);
      const personaKey = PERSONA_PROMPTS[body.persona] ? body.persona : "pro";
      const temp = Math.min(1.5, Math.max(0.1, Number(body.temperature) || 0.7));
      const maxTokens = Math.min(2400, Math.max(128, Number(body.maxTokens) || 512));
      const systemOverride = typeof body.systemOverride === "string" ? body.systemOverride.trim().slice(0, 1200) : "";
      const history = Array.isArray(body.history) ? body.history.slice(-8) : [];

      const contents = [];
      for (const h of history) {
        if (h && (h.role === "user" || h.role === "model") && typeof h.text === "string" && h.text.trim()) {
          contents.push({ role: h.role, parts: [{ text: h.text.slice(0, 1500) }] });
        }
      }

      const userParts = [];
      if (imageBase64) {
        userParts.push({ inlineData: { mimeType: "image/jpeg", data: imageBase64 } });
      }
      userParts.push({ text: prompt || "Explain what you see in this photo clearly and concisely." });
      contents.push({ role: "user", parts: userParts });

      const sysText = systemOverride || `${PERSONA_PROMPTS[personaKey]} You are chatting with ${userName}.`;

      const payload = {
        systemInstruction: {
          parts: [{ text: sysText }]
        },
        contents,
        generationConfig: {
          temperature: temp,
          maxOutputTokens: maxTokens
        }
      };

      const apiKey = String(env.GEMINI_API_KEY).trim();
      let lastErr = "Generative Model request failed";
      for (const model of MODELS) {
        try {
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey
            },
            body: JSON.stringify(payload)
          });
          const data = await r.json().catch(() => ({}));
          if (r.ok && data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) {
            const text = data.candidates[0].content.parts.map((p) => p.text || "").join("").trim();
            if (text) {
              const totalTokens = (data.usageMetadata && data.usageMetadata.totalTokenCount) || Math.ceil((prompt.length + text.length) / 4);
              return jsonResp({ text, model, tokens: totalTokens });
            }
          }
          lastErr = (data && data.error && data.error.message) ? data.error.message : `HTTP ${r.status}`;
        } catch (err) {
          lastErr = String(err && err.message ? err.message : err);
        }
      }
      return jsonResp({ error: lastErr }, 502);
    }

    return env.ASSETS.fetch(request);
  }
};
