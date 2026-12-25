function pesapalBase(env) {
  // Keep live as the safe default; sandbox must be enabled explicitly in Cloudflare.
  return String(env.PESAPAL_ENV || "").trim().toLowerCase() === "sandbox"
    ? "https://cybqa.pesapal.com/pesapalv3"
    : "https://pay.pesapal.com/v3";
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

const clean = (value, max = 160) => String(value ?? "").trim().slice(0, max);

function requiredEnv(env) {
  return ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "PESAPAL_CONSUMER_KEY", "PESAPAL_CONSUMER_SECRET"]
    .filter((key) => !env[key]);
}

function missingPesapalEnv(env) {
  return ["PESAPAL_CONSUMER_KEY", "PESAPAL_CONSUMER_SECRET"].filter((key) => !env[key]);
}

async function supabaseRequest(env, path, options = {}) {
  const response = await fetch(new URL(`/rest/v1/${path}`, env.SUPABASE_URL), {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase request failed (${response.status}): ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
}

async function pesapalToken(env) {
  const response = await fetch(`${pesapalBase(env)}/api/Auth/RequestToken`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      consumer_key: env.PESAPAL_CONSUMER_KEY,
      consumer_secret: env.PESAPAL_CONSUMER_SECRET,
    }),
  });
  const data = await response.json();
  if (!response.ok || !data.token) throw new Error(data.error?.message || data.message || "Pesapal authentication failed.");
  return data.token;
}

async function pesapalCall(env, path, token, body) {
  const response = await fetch(`${pesapalBase(env)}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error || (data.status && data.status !== "200")) {
    throw new Error(data.error?.message || data.message || "Pesapal request failed.");
  }
  return data;
}

async function getPesapalIpnList(env, token) {
  const response = await fetch(`${pesapalBase(env)}/api/URLSetup/GetIpnList`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error?.message || "Could not check registered Pesapal IPNs.");
  return Array.isArray(data) ? data : Array.isArray(data.ipn_list) ? data.ipn_list : Array.isArray(data.data) ? data.data : [];
}

async function ensurePesapalIpn(env, token, origin) {
  const ipnUrl = `${origin}/api/payments/pesapal/ipn`;
  // Reuse an existing registration so retries/deployments never create duplicates.
  const registered = await getPesapalIpnList(env, token);
  const existing = registered.find((item) =>
    String(item.url || "").replace(/\/$/, "") === ipnUrl.replace(/\/$/, "")
    && String(item.ipn_status ?? 1) !== "0"
  );
  if (existing?.ipn_id) return existing;

  const created = await pesapalCall(env, "/api/URLSetup/RegisterIPN", token, {
    url: ipnUrl,
    ipn_notification_type: "GET",
  });
  if (!created.ipn_id) throw new Error("Pesapal did not return an IPN registration ID.");
  return created;
}

function readJwtClaims(token) {
  try {
    const segment = String(token || "").split(".")[1];
    if (!segment) return {};
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
    return JSON.parse(atob(base64));
  } catch { return {}; }
}

async function isTidoriSuperAdminSessionVerified(env, userId, sessionId) {
  if (!userId || !sessionId) return false;
  try {
    return await supabaseRequest(env, "rpc/tidori_is_admin_session_verified", {
      method: "POST",
      body: JSON.stringify({ p_user_id: userId, p_session_id: sessionId }),
    }) === true;
  } catch (error) {
    console.error("Tidori SMS session check failed:", error.message);
    return false;
  }
}

async function requireSuperAdmin(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return { error: json({ error: "Sign in as the Tidori super administrator." }, 401) };

  const authResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return { error: json({ error: "Your session is invalid or has expired. Please sign in again." }, 401) };
  const authUser = await authResponse.json();
  const profiles = await supabaseRequest(env, `profiles?select=role&id=eq.${encodeURIComponent(authUser.id)}&limit=1`);
  if (profiles?.[0]?.role !== "super_admin") return { error: json({ error: "Only the Tidori super administrator can manage this setting." }, 403) };
  const sessionId = readJwtClaims(accessToken).session_id;
  if (!await isTidoriSuperAdminSessionVerified(env, authUser.id, sessionId)) {
    return { error: json({ error: "Complete SMS two-factor authentication before using Super Admin controls.", code: "PHONE_MFA_REQUIRED" }, 403) };
  }
  return { user: authUser, sessionId };
}

async function adminPesapalIpn(request, env) {
  const missingSupabase = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter((key) => !env[key]);
  if (missingSupabase.length) {
    return json({ code: "SUPABASE_WORKER_CONFIG_MISSING", missing: missingSupabase,
      error: "The Worker is missing its Supabase connection settings. Add the listed variables in Cloudflare before managing Pesapal." }, 503);
  }
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;

  const missing = missingPesapalEnv(env);
  if (missing.length) {
    return json({ code: "PESAPAL_CONFIG_MISSING", missing,
      error: "Pesapal API credentials have not been configured in this Cloudflare Worker. Add the missing secrets, deploy, then check again." }, 503);
  }

  try {
    const token = await pesapalToken(env);
    const origin = new URL(request.url).origin;
    const ipnUrl = `${origin}/api/payments/pesapal/ipn`;
    if (request.method === "POST") {
      const registration = await ensurePesapalIpn(env, token, origin);
      return json({ configured: true, registered: true, url: ipnUrl, ipn: registration, message: "Pesapal IPN is registered and ready." });
    }
    const registered = await getPesapalIpnList(env, token);
    const matching = registered.find(item => String(item.url || "").replace(/\/$/, "") === ipnUrl.replace(/\/$/, ""));
    return json({
      configured: true,
      registered: Boolean(matching?.ipn_id && String(matching.ipn_status ?? 1) !== "0"),
      url: ipnUrl,
      ipn: matching || null,
      message: matching?.ipn_id && String(matching.ipn_status ?? 1) !== "0" ? "An active IPN registration was found." : "No active registration was found for this website URL.",
    });
  } catch (error) {
    return json({ error: error.message || "Could not communicate with Pesapal." }, 502);
  }
}


async function authAdminRequest(env, path, method = "GET", body) {
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1${path}`, {
    method,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.msg || payload.message || payload.error_description || payload.error || `Supabase Auth returned HTTP ${response.status}.`);
  }
  return payload;
}


function normaliseUgandanMobile(value) {
  let digits = String(value || "").trim().replace(/[^0-9]/g, "");
  if (digits.startsWith("256")) digits = digits.slice(3);
  else if (digits.startsWith("0")) digits = digits.slice(1);
  if (!/^[37][0-9]{8}$/.test(digits)) return null;
  return `+256${digits}`;
}

function normaliseTidoriMfaPhone(value) {
  const raw = String(value || "").trim();
  if (!raw || !/^\+?[0-9\s().-]+$/.test(raw)) return null;
  return normaliseUgandanMobile(raw);
}

async function requireSmsAdmin(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return { error: json({ error: "Sign in as a Tidori administrator." }, 401) };
  const authResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return { error: json({ error: "Your session is invalid or has expired." }, 401) };
  const authUser = await authResponse.json();
  const profiles = await supabaseRequest(env, `profiles?select=role&id=eq.${encodeURIComponent(authUser.id)}&limit=1`);
  const role = profiles?.[0]?.role;
  if (!["admin", "super_admin"].includes(role)) {
    return { error: json({ error: "Only Tidori administrators can access the SMS Centre." }, 403) };
  }
  if (role === "super_admin") {
    const sessionId = readJwtClaims(accessToken).session_id;
    if (!await isTidoriSuperAdminSessionVerified(env, authUser.id, sessionId)) {
      return { error: json({ error: "Complete SMS two-factor authentication before using Super Admin SMS controls.", code: "PHONE_MFA_REQUIRED" }, 403) };
    }
  }
  return { user: authUser };
}

async function verifySupabaseSendSmsHook(rawBody, request, secret) {
  if (!secret || !secret.startsWith("v1,whsec_")) return false;
  const id = request.headers.get("webhook-id") || "";
  const timestamp = request.headers.get("webhook-timestamp") || "";
  const signatures = request.headers.get("webhook-signature") || "";
  if (!id || !/^\d+$/.test(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const encodedSecret = secret.slice("v1,whsec_".length);
  let keyBytes;
  try {
    const binary = atob(encodedSecret);
    keyBytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch { return false; }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  const expected = btoa(String.fromCharCode(...digest));
  return signatures.split(" ").some(value => {
    const [version, signature] = value.split(",");
    if (version !== "v1" || !signature || signature.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

async function getTidoriSuperAdminSmsContext(request, env) {
  const accessToken = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return { error: json({ error: "Sign in again to continue." }, 401) };
  const authResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return { error: json({ error: "Your session has expired. Sign in again." }, 401) };
  const user = await authResponse.json();
  const claims = readJwtClaims(accessToken);
  const sessionId = claims.session_id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(sessionId || ""))) {
    return { error: json({ error: "Your login session could not be verified. Sign in again." }, 401) };
  }
  const profiles = await supabaseRequest(env, `profiles?select=role,phone&id=eq.${encodeURIComponent(user.id)}&limit=1`);
  if (profiles?.[0]?.role !== "super_admin") return { error: json({ error: "Only the Tidori Super Admin can use this security check." }, 403) };
  return { user, sessionId, profile: profiles[0], accessToken };
}

function maskTidoriPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : "";
}

function randomHex(length = 16) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function tidoriSmsMfaStatus(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
  try {
    const context = await getTidoriSuperAdminSmsContext(request, env);
    if (context.error) return context.error;
    const savedPhone = normaliseUgandanMobile(context.profile.phone) || normaliseUgandanMobile(context.user.phone);
    const verified = await isTidoriSuperAdminSessionVerified(env, context.user.id, context.sessionId);
    return json({ success: true, verified, hasPhone: Boolean(savedPhone), phone: maskTidoriPhone(savedPhone) });
  } catch (error) {
    console.error("Tidori SMS security status failed:", error.message);
    return json({ error: "Could not check your SMS security status. Please try again." }, 503);
  }
}

async function tidoriSmsMfaChallenge(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!env.SMSUG_API_KEY) return json({ error: "The production SMS provider is not configured on the Tidori Worker." }, 503);
  let body = {};
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  try {
    const context = await getTidoriSuperAdminSmsContext(request, env);
    if (context.error) return context.error;
    const savedPhone = normaliseUgandanMobile(context.profile.phone) || normaliseUgandanMobile(context.user.phone);
    const requestedPhone = normaliseTidoriMfaPhone(body.phone);
    if (savedPhone && requestedPhone && savedPhone !== requestedPhone) {
      return json({ error: "A phone number is already registered. Contact the Tidori administrator to change it securely." }, 409);
    }
    const phone = savedPhone || requestedPhone;
    if (!phone) return json({ error: "Enter a valid Ugandan mobile number, such as 07XXXXXXXX or +2567XXXXXXXX." }, 400);

    const challengeId = crypto.randomUUID();
    const otp = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const salt = randomHex(16);
    const otpHash = await sha256Hex(`${salt}:${challengeId}:${otp}`);
    await supabaseRequest(env, "rpc/tidori_create_admin_mfa_challenge", {
      method: "POST",
      body: JSON.stringify({
        p_challenge_id: challengeId, p_user_id: context.user.id,
        p_session_id: context.sessionId, p_phone: phone,
        p_otp_hash: otpHash, p_otp_salt: salt,
      }),
    });

    try {
      await sendTransactionalSms(
        env, phone,
        `Tidori login code: ${otp}. Expires in 5 minutes. Do not share this code.`,
        "Tidori verification", crypto.randomUUID()
      );
    } catch (error) {
      await supabaseRequest(env, "rpc/tidori_invalidate_admin_mfa_challenge", {
        method: "POST", body: JSON.stringify({ p_challenge_id: challengeId, p_user_id: context.user.id, p_session_id: context.sessionId }),
      }).catch(() => null);
      console.error("Tidori Super Admin OTP delivery failed:", error.message);
      return json({ error: "The SMS could not be delivered. Please try again shortly." }, 502);
    }
    return json({ success: true, challengeId, phone: maskTidoriPhone(phone), expiresIn: 300, resendIn: 60 });
  } catch (error) {
    const message = String(error.message || "");
    if (message.includes("RESEND_WAIT")) return json({ error: "Please wait 60 seconds before requesting another code." }, 429);
    if (message.includes("HOURLY_LIMIT")) return json({ error: "Too many verification codes have been requested. Try again later." }, 429);
    console.error("Tidori Super Admin OTP challenge failed:", message);
    return json({ error: "Could not create a security code. Please try again." }, 503);
  }
}

async function tidoriSmsMfaVerify(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  let body = {};
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const challengeId = String(body.challengeId || "");
  const code = String(body.code || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId) || !/^[0-9]{6}$/.test(code)) {
    return json({ error: "Enter the six-digit SMS verification code." }, 400);
  }
  try {
    const context = await getTidoriSuperAdminSmsContext(request, env);
    if (context.error) return context.error;
    const salt = await supabaseRequest(env, "rpc/tidori_get_admin_mfa_challenge_salt", {
      method: "POST",
      body: JSON.stringify({ p_challenge_id: challengeId, p_user_id: context.user.id, p_session_id: context.sessionId }),
    });
    if (typeof salt !== "string" || !salt) return json({ error: "This code has expired or is no longer valid. Request a new one." }, 400);
    const suppliedHash = await sha256Hex(`${salt}:${challengeId}:${code}`);
    const phone = await supabaseRequest(env, "rpc/tidori_verify_admin_mfa_challenge", {
      method: "POST",
      body: JSON.stringify({
        p_challenge_id: challengeId, p_user_id: context.user.id,
        p_session_id: context.sessionId, p_otp_hash: suppliedHash,
      }),
    });
    if (typeof phone !== "string" || !normaliseUgandanMobile(phone)) {
      return json({ error: "The code is incorrect, expired, or has already been used. Check it and try again." }, 400);
    }

    // Persist the verified phone in both Supabase Auth and the Tidori profile.
    const currentAuthPhone = normaliseUgandanMobile(context.user.phone);
    if (currentAuthPhone !== phone || !context.user.phone_confirmed_at) {
      const updateAuth = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(context.user.id)}`, {
        method: "PUT",
        headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ phone, phone_confirm: true }),
      });
      const authBody = await updateAuth.json().catch(() => ({}));
      if (!updateAuth.ok) {
        const detail = String(authBody.msg || authBody.message || authBody.error_description || authBody.error || "");
        return json({ error: detail.toLowerCase().includes("already") ? "This phone number is already attached to another account. Use a different number." : "Supabase could not save this verified phone number. Please contact support." }, updateAuth.status === 422 ? 409 : 502);
      }
    }
    await supabaseRequest(env, `profiles?id=eq.${encodeURIComponent(context.user.id)}`, {
      method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ phone }),
    });
    await supabaseRequest(env, "rpc/tidori_create_admin_mfa_session", {
      method: "POST",
      body: JSON.stringify({ p_user_id: context.user.id, p_session_id: context.sessionId, p_phone: phone }),
    });
    return json({ success: true, phone: maskTidoriPhone(phone), message: "Your phone number is verified and saved to your Tidori account." });
  } catch (error) {
    console.error("Tidori Super Admin OTP verification failed:", error.message);
    return json({ error: "Could not complete SMS verification. Request a new code and try again." }, 503);
  }
}

async function supabaseSendSmsHook(request, env) {
  if (request.method !== "POST") return json({ error: { message: "Method not allowed." } }, 405);
  if (!env.SUPABASE_SEND_SMS_HOOK_SECRET || !env.SMSUG_API_KEY || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: { message: "The Tidori SMS authentication hook is not configured." } }, 503);
  }
  const rawBody = await request.text();
  if (rawBody.length > 20000) return json({ error: { message: "Payload too large." } }, 413);
  if (!await verifySupabaseSendSmsHook(rawBody, request, env.SUPABASE_SEND_SMS_HOOK_SECRET)) {
    return json({ error: { message: "Invalid Supabase SMS hook signature." } }, 401);
  }
  let event;
  try { event = JSON.parse(rawBody); } catch { return json({ error: { message: "Invalid JSON." } }, 400); }
  const phone = normaliseUgandanMobile(event?.user?.phone);
  const otp = clean(event?.sms?.otp, 12);
  if (!phone || !/^[0-9]{6,8}$/.test(otp)) return json({ error: { message: "The authentication phone or OTP is invalid." } }, 400);
  try {
    await sendTransactionalSms(env, phone, `Tidori login code: ${otp}. Expires in 5 minutes. Do not share this code.`, "Tidori verification", request.headers.get("webhook-id") || crypto.randomUUID());
    return json({});
  } catch (error) {
    console.error("Supabase SMS hook delivery failed:", error.message);
    return json({ error: { message: "Tidori could not deliver the authentication code. Please try again." } }, 502);
  }
}

async function smsugRequest(env, path, options = {}) {
  const response = await fetch(`https://app.sms.ug/api${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${String(env.SMSUG_API_KEY || "")}`,
      accept: "application/json",
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.status === "error") {
    const reason = payload?.message || payload?.error || payload?.detail || `SMSUG returned HTTP ${response.status}.`;
    throw new Error(reason);
  }
  return payload;
}

function smsugDbStatus(status) {
  const value = String(status || "").toLowerCase();
  if (value === "delivered") return "sent";
  if (["failed", "cancelled", "rejected", "blocked"].includes(value)) return "failed";
  return "queued";
}

function hexToBytes(hex) {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return Uint8Array.from(hex.match(/.{2}/g), byte => parseInt(byte, 16));
}

async function verifySmsugWebhookSignature(rawBody, header, secret) {
  const match = String(header || "").match(/^t=(\d+),v1=([0-9a-f]{64})$/i);
  if (!match || !secret) return false;
  const timestamp = Number(match[1]);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = new Uint8Array(await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(`${match[1]}.${rawBody}`)
  ));
  const supplied = hexToBytes(match[2]);
  if (!supplied || supplied.length !== digest.length) return false;
  let difference = 0;
  for (let i = 0; i < digest.length; i += 1) difference |= digest[i] ^ supplied[i];
  return difference === 0;
}

async function smsugDeliveryWebhook(request, env) {
  if (request.method === "GET") {
    return json({
      service: "smsug-delivery-webhook",
      configured: Boolean(env.SMSUG_WEBHOOK_SECRET && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
      method: "POST",
    }, env.SMSUG_WEBHOOK_SECRET ? 200 : 503);
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!env.SMSUG_WEBHOOK_SECRET || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: "SMSUG webhook is not configured." }, 503);
  }

  const rawBody = await request.text();
  if (rawBody.length > 16384) return json({ error: "Payload too large." }, 413);
  const valid = await verifySmsugWebhookSignature(
    rawBody, request.headers.get("X-SMSUG-Signature"), env.SMSUG_WEBHOOK_SECRET
  );
  if (!valid) return json({ error: "Invalid webhook signature." }, 401);

  let event;
  try { event = JSON.parse(rawBody); } catch { return json({ error: "Invalid JSON." }, 400); }
  if (event?.event !== "delivery.updated") return json({ error: "Unsupported event." }, 400);
  const token = clean(event.message_token, 120);
  const phone = normaliseUgandanMobile(event.phone);
  const providerStatus = clean(event.status, 40).toLowerCase();
  if (!token || !phone || !providerStatus) return json({ error: "Required delivery fields are missing." }, 400);

  try {
    const rows = await supabaseRequest(env,
      `sms_message_logs?select=id,status,provider_status,provider_response&provider=eq.smsug&provider_message_id=eq.${encodeURIComponent(token)}&recipient_phone=eq.${encodeURIComponent(phone)}&limit=10`
    );
    if (!rows?.length) {
      // A callback can arrive before the send request has finished recording its token.
      // Ask SMSUG to retry rather than acknowledge and lose that report.
      return json({ error: "Matching SMS record not found yet." }, 503);
    }

    const nextStatus = smsugDbStatus(providerStatus);
    for (const row of rows) {
      const current = String(row.provider_status || "").toLowerCase();
      const currentIsFinal = ["delivered", "failed", "cancelled", "rejected", "blocked"].includes(current);
      if (currentIsFinal && current !== providerStatus) continue;
      const update = {
        status: nextStatus,
        provider_status: providerStatus,
        provider_response: {
          ...(row.provider_response && typeof row.provider_response === "object" ? row.provider_response : {}),
          latest_delivery_report: {
            event: event.event,
            created: event.created ?? null,
            phone,
            status: providerStatus,
          },
        },
        error_message: ["failed", "cancelled", "rejected", "blocked"].includes(providerStatus) ? providerStatus : null,
      };
      await supabaseRequest(env, `sms_message_logs?id=eq.${encodeURIComponent(row.id)}`, {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify(update),
      });
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("SMSUG webhook processing failed:", error.message);
    return json({ error: "Could not save delivery report." }, 500);
  }
}

async function refreshSmsugHistory(env, history) {
  const tokens = [...new Set((history || [])
    .filter(row => row.provider === "smsug" && row.provider_message_id)
    .map(row => row.provider_message_id))].slice(0, 20);
  for (const token of tokens) {
    try {
      const report = await smsugRequest(env, `/sms/${encodeURIComponent(token)}?page=1`);
      const recipientRows = Array.isArray(report.recipients) ? report.recipients : [];
      const byPhone = new Map(recipientRows.map(row => [normaliseUgandanMobile(row.phone), row]));
      for (const log of history.filter(row => row.provider === "smsug" && row.provider_message_id === token)) {
        const result = byPhone.get(normaliseUgandanMobile(log.recipient_phone));
        if (!result) continue;
        const providerStatus = String(result.status || report.state || "pending").toLowerCase();
        const update = {
          status: smsugDbStatus(providerStatus),
          provider_status: providerStatus,
          provider_cost: result.cost == null ? null : String(result.cost),
          provider_response: {
            ...(log.provider_response && typeof log.provider_response === "object" ? log.provider_response : {}),
            token,
            state: report.state || null,
            recipient: result,
            latest_delivery_report: {
              source: "status_query",
              created: result.created ?? result.updated_at ?? report.created ?? null,
              phone: normaliseUgandanMobile(log.recipient_phone),
              status: providerStatus,
            },
          },
          error_message: ["failed", "cancelled", "rejected"].includes(providerStatus) ? providerStatus : null,
        };
        await supabaseRequest(env, `sms_message_logs?id=eq.${encodeURIComponent(log.id)}`, {
          method: "PATCH",
          headers: { prefer: "return=minimal" },
          body: JSON.stringify(update),
        });
        Object.assign(log, update);
      }
    } catch (error) {
      console.error("SMSUG delivery refresh failed:", token, error.message);
    }
  }
  return history;
}



async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function kampalaTimestamp(value = new Date()) {
  return new Intl.DateTimeFormat("en-UG", {
    timeZone: "Africa/Kampala", dateStyle: "medium", timeStyle: "short", hour12: true,
  }).format(new Date(value)) + " EAT";
}

async function sendTransactionalSms(env, phone, message, title = "Tidori Ministries", idempotencyKey = null) {
  if (!env.SMSUG_API_KEY) throw new Error("SMSUG is not configured.");
  const settings = await supabaseRequest(env, "sms_settings?select=is_enabled&limit=1");
  if (settings?.[0]?.is_enabled !== true) throw new Error("SMS sending is disabled in Tidori settings.");
  // SMSUG accepts idempotency keys of at most 64 URL-safe characters.
  // Hash the full internal event key so payment retries remain deterministic
  // without exceeding the provider's limit or leaking transaction identifiers.
  const providerIdempotencyKey = idempotencyKey
    ? `tidori_${(await sha256Hex(String(idempotencyKey))).slice(0, 56)}`
    : crypto.randomUUID();
  const response = await smsugRequest(env, "/sms", {
    method: "POST",
    headers: { "Idempotency-Key": providerIdempotencyKey },
    body: JSON.stringify({ title, message, contacts: [phone] }),
  });
  if (response.status !== "success" || !response.token) throw new Error(response.message || "SMSUG did not accept the message.");
  await supabaseRequest(env, "sms_message_logs", {
    method: "POST", headers: { prefer: "return=minimal" },
    body: JSON.stringify([{
      recipient_phone: phone,
      message: title === "Tidori verification" ? "Tidori verification code [redacted]" : message,
      status: String(response.state || "").toLowerCase() === "queued" ? "queued" : "sent",
      provider: "smsug", provider_message_id: response.token,
      provider_status: String(response.state || "sent").toLowerCase(),
      provider_response: { token: response.token, state: response.state || null, category: title },
    }]),
  });
  return response;
}
async function sendPayerPaymentConfirmation(env, { phone, name, service, amount, currency, reference, idempotencyKey }) {
  const recipient = normaliseUgandanMobile(phone);
  if (!recipient) {
    console.warn("Payment verified, but payer confirmation SMS was skipped because no valid payer phone is recorded.", { service, reference });
    return { sent: false, reason: "missing_phone" };
  }
  const message = `Tidori Ministries: Payment confirmed. Thank you ${clean(name || "for your payment", 60)}. Service: ${clean(service, 60)}. Amount: ${clean(currency || "UGX", 3)} ${Number(amount || 0).toLocaleString()}. Ref: ${clean(reference, 50)}. ${kampalaTimestamp()}.`;
  try {
    const result = await sendTransactionalSms(env, recipient, message, "Payment confirmation", idempotencyKey);
    return { sent: true, provider_message_id: result.token || null };
  } catch (error) {
    console.error("Payer payment confirmation SMS failed:", { service, reference, error: error.message });
    return { sent: false, reason: error.message };
  }
}

async function recordSecurityAudit(env, event) {
  try {
    await supabaseRequest(env, "security_audit_logs", {
      method: "POST", headers: { prefer: "return=minimal" },
      body: JSON.stringify([{
        actor_user_id: event.actor_user_id || null,
        subject_user_id: event.subject_user_id || null,
        application_id: event.application_id || null,
        event_type: clean(event.event_type, 80),
        outcome: event.outcome || "success",
        details: event.details || {},
      }]),
    });
  } catch (error) { console.error("Tidori security audit write failed:", error.message); }
}

async function verificationApi(request, env, action) {
  const access = await requireApplicant(request, env);
  if (access.error) return access.error;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object") return json({ error: "Invalid verification request." }, 400);

  if (action === "challenge") {
    const applicationId = clean(input.application_id, 50);
    const role = clean(input.contact_role, 20);
    const phone = normaliseUgandanMobile(input.phone);
    if (!/^[0-9a-f-]{36}$/i.test(applicationId) || !["applicant","parent_1","parent_2","guardian"].includes(role) || !phone) {
      return json({ error: "Enter a valid phone number and contact details." }, 400);
    }
    const applications = await supabaseRequest(env,
      `bursary_applications?select=id,applicant_id,application_status& id=eq.${encodeURIComponent(applicationId)}&limit=1`.replace("& id=", "&id="));
    const application = applications?.[0];
    if (!application || application.applicant_id !== access.user.id || !["draft","awaiting_payment","submitted"].includes(application.application_status)) {
      return json({ error: "This bursary application is not available for phone verification." }, 404);
    }
    const recent = await supabaseRequest(env,
      `verification_challenges?select=id&purpose=eq.phone_verification&destination=eq.${encodeURIComponent(phone)}&created_at=gt.${encodeURIComponent(new Date(Date.now()-60000).toISOString())}&limit=1`);
    if (recent?.length) return json({ error: "Please wait 60 seconds before requesting another code." }, 429);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const id = crypto.randomUUID();
    const codeHash = await sha256Hex(`${id}:${code}:${env.SUPABASE_SERVICE_ROLE_KEY}`);
    await supabaseRequest(env, "verification_challenges", {
      method: "POST", headers: { prefer: "return=minimal" },
      body: JSON.stringify([{
        id, purpose: "phone_verification", subject_user_id: access.user.id,
        application_id: applicationId, contact_role: role, channel: "sms",
        destination: phone, code_hash: codeHash,
        expires_at: new Date(Date.now()+5*60*1000).toISOString(),
        attempts: 0, max_attempts: 5,
      }]),
    });
    try {
      await sendTransactionalSms(env, phone, `Your Tidori verification code is ${code}. It expires in 5 minutes. Do not share this code.`, "Tidori verification", id);
    } catch (error) {
      await supabaseRequest(env, `verification_challenges?id=eq.${id}`, {
        method: "DELETE", headers: { prefer: "return=minimal" },
      }).catch(() => {});
      return json({ error: error.message || "Could not send the verification code." }, 502);
    }
    await recordSecurityAudit(env, { actor_user_id: access.user.id, application_id: applicationId, event_type: "phone_verification_code_sent", details: { contact_role: role, destination_last4: phone.slice(-4) } });
    return json({ success: true, challenge_id: id, expires_in: 300, resend_after: 60 });
  }

  if (action === "verify") {
    const challengeId = clean(input.challenge_id, 50);
    const code = clean(input.code, 6);
    if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^[0-9]{6}$/.test(code)) {
      return json({ error: "Enter the six-digit verification code." }, 400);
    }
    const rows = await supabaseRequest(env,
      `verification_challenges?select=id,purpose,subject_user_id,application_id,contact_role,destination,code_hash,expires_at,attempts,max_attempts,consumed_at&id=eq.${encodeURIComponent(challengeId)}&limit=1`);
    const challenge = rows?.[0];
    if (!challenge || challenge.subject_user_id !== access.user.id || challenge.purpose !== "phone_verification") {
      return json({ error: "This verification request is invalid. Request a new code." }, 404);
    }
    if (challenge.consumed_at) return json({ error: "This code has already been used. Request a new one." }, 409);
    if (new Date(challenge.expires_at).getTime() <= Date.now()) return json({ error: "This code has expired. Request a new one." }, 410);
    if (Number(challenge.attempts) >= Number(challenge.max_attempts)) return json({ error: "Too many incorrect attempts. Request a new code." }, 429);
    const expected = await sha256Hex(`${challenge.id}:${code}:${env.SUPABASE_SERVICE_ROLE_KEY}`);
    if (expected !== challenge.code_hash) {
      await supabaseRequest(env, `verification_challenges?id=eq.${challenge.id}&attempts=eq.${challenge.attempts}&consumed_at=is.null`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ attempts: Number(challenge.attempts) + 1 }),
      });
      return json({ error: `Incorrect code. ${Math.max(0, Number(challenge.max_attempts)-Number(challenge.attempts)-1)} attempts remaining.` }, 400);
    }
    const consumed = await supabaseRequest(env,
      `verification_challenges?id=eq.${challenge.id}&consumed_at=is.null&attempts=eq.${challenge.attempts}`, {
        method: "PATCH", headers: { prefer: "return=representation" },
        body: JSON.stringify({ consumed_at: new Date().toISOString() }),
      });
    if (!consumed?.length) return json({ error: "This code has already been used. Request a new one." }, 409);
    const existingContact = await supabaseRequest(env,
      `verified_contacts?select=id&application_id=eq.${encodeURIComponent(challenge.application_id)}&contact_role=eq.${challenge.contact_role}&phone_e164=eq.${encodeURIComponent(challenge.destination)}&limit=1`);
    const contactRecord = {
      user_id: access.user.id, application_id: challenge.application_id,
      contact_role: challenge.contact_role, phone_e164: challenge.destination,
      challenge_id: challenge.id, verified_at: new Date().toISOString(),
    };
    if (existingContact?.[0]?.id) {
      await supabaseRequest(env, `verified_contacts?id=eq.${existingContact[0].id}`, {
        method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify(contactRecord),
      });
    } else {
      await supabaseRequest(env, "verified_contacts", {
        method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify([contactRecord]),
      });
    }
    const timestampField = ({
      applicant: "applicant_phone_verified_at",
      parent_1: "parent1_phone_verified_at",
      parent_2: "parent2_phone_verified_at",
      guardian: "guardian_phone_verified_at",
    })[challenge.contact_role];
    await supabaseRequest(env, `bursary_applications?id=eq.${encodeURIComponent(challenge.application_id)}&applicant_id=eq.${encodeURIComponent(access.user.id)}`, {
      method: "PATCH", headers: { prefer: "return=minimal" },
      body: JSON.stringify({ [timestampField]: new Date().toISOString() }),
    });
    await recordSecurityAudit(env, { actor_user_id: access.user.id, application_id: challenge.application_id, event_type: "phone_verification_succeeded", details: { contact_role: challenge.contact_role, destination_last4: challenge.destination.slice(-4) } });
    return json({ success: true, contact_role: challenge.contact_role, phone: challenge.destination, verified_at: new Date().toISOString() });
  }
  return json({ error: "Unknown verification action." }, 404);
}

async function dispatchDirectorEvent(env, event) {
  try {
    const [settingsRows, directorRows] = await Promise.all([
      supabaseRequest(env, "director_notification_settings?select=application_notifications_enabled,appointment_notifications_enabled,financial_notifications_enabled&id=eq.1&limit=1"),
      supabaseRequest(env, "profiles?select=id,full_name,phone,membership_position,member_status&membership_position=ilike.Director&member_status=in.(member,leader)&phone=not.is.null&limit=1"),
    ]);
    const settings = settingsRows?.[0];
    const director = directorRows?.[0];
    if (!director) return { skipped: true, reason: "No active member is assigned the Director membership position." };
    const applicationEvent = event.event_type === "application_submitted";
    const appointmentEvent = event.event_type === "appointment_requested";
    if (applicationEvent && !settings?.application_notifications_enabled) return { skipped: true, reason: "Bursary application notifications are disabled." };
    if (appointmentEvent && !settings?.appointment_notifications_enabled) return { skipped: true, reason: "Appointment notifications are disabled." };
    if (!applicationEvent && !appointmentEvent && !settings?.financial_notifications_enabled) return { skipped: true, reason: "Financial notifications are disabled." };
    const phone = normaliseUgandanMobile(director.phone);
    if (!phone) return { skipped: true, reason: "The assigned Director does not have a valid phone number." };
    const idempotencyKey = clean(event.idempotency_key, 200);
    if (!idempotencyKey) return { skipped: true, reason: "Missing event idempotency key." };
    const created = await supabaseRequest(env, "notification_outbox?on_conflict=idempotency_key", {
      method: "POST", headers: { prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify([{
        event_type: event.event_type, source_table: event.source_table,
        source_id: String(event.source_id), idempotency_key: idempotencyKey,
        recipient_phone: phone, message: clean(event.message, 1000),
        event_payload: { ...(event.payload || {}), recipient_user_id: director.id, recipient_name: director.full_name, membership_position: director.membership_position },
        status: "pending",
      }]),
    });
    let row = created?.[0];
    if (!row) {
      // A previous callback may have created the outbox row but failed delivery.
      // Reuse that failed row so a verified payment retry can recover it.
      const existing = await supabaseRequest(env,
        `notification_outbox?select=*&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`);
      row = existing?.[0];
      if (!row || row.status !== "failed") return { duplicate: true, status: row?.status || null };
    }
    try {
      const smsResult = await sendTransactionalSms(env, phone, row.message, "Tidori Director alert", row.idempotency_key);
      await supabaseRequest(env, `notification_outbox?id=eq.${row.id}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", attempts: Number(row.attempts || 0) + 1, provider_message_id: smsResult.token || null, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(), last_error: null }),
      });
      return { sent: true, recipient_user_id: director.id };
    } catch (error) {
      await supabaseRequest(env, `notification_outbox?id=eq.${row.id}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "failed", attempts: 1, last_error: clean(error.message, 500), updated_at: new Date().toISOString() }),
      });
      return { sent: false, error: error.message };
    }
  } catch (error) {
    console.error("Director notification dispatch failed:", error.message);
    return { sent: false, error: error.message };
  }
}

async function markInvitationAcceptedApi(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const access = await requireApplicant(request, env);
  if (access.error) return access.error;
  const rows = await supabaseRequest(env,
    `account_invitations?select=id&invited_user_id=eq.${encodeURIComponent(access.user.id)}&status=eq.sent&limit=10`);
  if (rows?.length) {
    await supabaseRequest(env,
      `account_invitations?invited_user_id=eq.${encodeURIComponent(access.user.id)}&status=eq.sent`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "accepted", accepted_at: new Date().toISOString() }),
      });
    await recordSecurityAudit(env, { actor_user_id: access.user.id, subject_user_id: access.user.id, event_type: "invitation_accepted", details: { invitation_count: rows.length } });
  }
  return json({ success: true });
}

async function manualFinancialEventApi(request, env) {
  const access = await requireSmsAdmin(request, env);
  if (access.error) return access.error;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const input = await request.json().catch(() => null);
  const table = clean(input?.source_table, 50);
  const id = clean(input?.source_id, 50);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !["appointments","finance_expenses"].includes(table)) {
    return json({ error: "Unsupported financial transaction." }, 400);
  }
  try {
    if (table === "appointments") {
      const rows = await supabaseRequest(env,
        `appointments?select=id,full_name,appointment_type,fee_amount,currency,payment_status,payment_method,payment_reference,paid_at,created_at& id=eq.${encodeURIComponent(id)}&limit=1`.replace("& id=", "&id="));
      const row = rows?.[0];
      if (!row || row.payment_status !== "paid") return json({ error: "The appointment payment is not recorded as paid." }, 409);
      const eventKey = `manual_payment_recorded:appointments:${row.id}:${clean(row.payment_reference || row.paid_at || "paid",100)}`;
      const result = await dispatchDirectorEvent(env, {
        event_type: "manual_payment_recorded", source_table: table, source_id: id, idempotency_key: eventKey,
        message: `Tidori finance: PAYMENT RECEIVED (manually recorded). Service: Pastor appointment — ${clean(row.appointment_type,50)}. Payer: ${clean(row.full_name,70)}. Amount: ${clean(row.currency || "UGX",3)} ${Number(row.fee_amount || 0).toLocaleString()}. Method: ${clean(row.payment_method || "Not specified",50)}. Ref: ${clean(row.payment_reference || "Not supplied",70)}. ${kampalaTimestamp(row.paid_at || row.created_at || new Date())}.`,
        payload: { service: "Pastor appointment", payer: row.full_name, amount: row.fee_amount, currency: row.currency || "UGX", payment_method: row.payment_method, reference: row.payment_reference, status: "paid", recorded_by: access.user.id },
      });
      return json({ success: true, notification: result });
    }
    const rows = await supabaseRequest(env,
      `finance_expenses?select=id,expense_date,category,description,amount,currency,payment_method,reference,created_at& id=eq.${encodeURIComponent(id)}&limit=1`.replace("& id=", "&id="));
    const row = rows?.[0];
    if (!row) return json({ error: "The financial expense record was not found." }, 404);
    const result = await dispatchDirectorEvent(env, {
      event_type: "expense_recorded", source_table: table, source_id: id,
      idempotency_key: `expense_recorded:finance_expenses:${row.id}`,
      message: `Tidori finance: EXPENSE RECORDED. Category/service: ${clean(row.category,60)}. Details: ${clean(row.description,90)}. Amount: ${clean(row.currency || "UGX",3)} ${Number(row.amount || 0).toLocaleString()}. Method: ${clean(row.payment_method || "Not specified",50)}. Ref: ${clean(row.reference || "Not supplied",70)}. Date: ${clean(row.expense_date,30)}. Recorded: ${kampalaTimestamp(row.created_at || new Date())}.`,
      payload: { category: row.category, description: row.description, amount: row.amount, currency: row.currency || "UGX", payment_method: row.payment_method, reference: row.reference, status: "expense_recorded", recorded_by: access.user.id },
    });
    return json({ success: true, notification: result });
  } catch (error) {
    console.error("Manual financial event notification failed:", error.message);
    return json({ error: "The financial record was saved, but its Director notification could not be processed." }, 502);
  }
}

async function directorNotificationsApi(request, env) {
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;
  try {
    if (request.method === "GET") {
      const [settingsRows, directorRows, history, securityAudit] = await Promise.all([
        supabaseRequest(env, "director_notification_settings?select=*&id=eq.1&limit=1"),
        supabaseRequest(env, "profiles?select=id,full_name,email,phone,membership_position,member_status&membership_position=ilike.Director&member_status=in.(member,leader)&limit=1"),
        supabaseRequest(env, "notification_outbox?select=id,event_type,source_table,source_id,recipient_phone,message,status,attempts,last_error,created_at,sent_at&order=created_at.desc&limit=50"),
        supabaseRequest(env, "security_audit_logs?select=id,event_type,outcome,actor_user_id,subject_user_id,application_id,details,created_at&order=created_at.desc&limit=50"),
      ]);
      const director = directorRows?.[0] || null;
      const settings = {
        ...(settingsRows?.[0] || {}),
        recipient_user_id: director?.id || null,
        recipient_name: director?.full_name || "",
        recipient_phone: director?.phone || "",
        membership_position: director?.membership_position || "",
      };
      return json({ settings, director, history: history || [], securityAudit: securityAudit || [], smsConfigured: Boolean(env.SMSUG_API_KEY) });
    }
    if (request.method === "POST") {
      const input = await request.json().catch(() => null);
      if (input?.action === "retry") {
        const id = clean(input.id, 50);
        const rows = await supabaseRequest(env, `notification_outbox?select=*&id=eq.${encodeURIComponent(id)}&status=eq.failed&limit=1`);
        const row = rows?.[0];
        if (!row) return json({ error: "No failed notification was found." }, 404);
        try {
          const sent = await sendTransactionalSms(env, row.recipient_phone, row.message, "Tidori Director alert", row.idempotency_key);
          await supabaseRequest(env, `notification_outbox?id=eq.${row.id}`, {
            method: "PATCH", headers: { prefer: "return=minimal" },
            body: JSON.stringify({ status: "sent", attempts: Number(row.attempts||0)+1, provider_message_id: sent.token || null, sent_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }),
          });
          return json({ success: true });
        } catch (error) {
          await supabaseRequest(env, `notification_outbox?id=eq.${row.id}`, {
            method: "PATCH", headers: { prefer: "return=minimal" },
            body: JSON.stringify({ attempts: Number(row.attempts||0)+1, last_error: clean(error.message, 500), updated_at: new Date().toISOString() }),
          });
          return json({ error: error.message || "Notification retry failed." }, 502);
        }
      }
      const directorRows = await supabaseRequest(env, "profiles?select=id,full_name,phone,membership_position,member_status&membership_position=ilike.Director&member_status=in.(member,leader)&limit=1");
      const director = directorRows?.[0];
      if (!director) return json({ error: "Assign the Director membership position to an active member before saving notification preferences." }, 409);
      const recipientPhone = normaliseUgandanMobile(director.phone);
      if (!recipientPhone) return json({ error: "The member assigned as Director needs a valid phone number in their profile." }, 409);
      const update = {
        id: 1,
        recipient_user_id: director.id,
        recipient_name: clean(director.full_name, 120),
        recipient_phone: recipientPhone,
        application_notifications_enabled: input?.application_notifications_enabled === true,
        appointment_notifications_enabled: input?.appointment_notifications_enabled === true,
        financial_notifications_enabled: input?.financial_notifications_enabled === true,
        updated_by: access.user.id,
        updated_at: new Date().toISOString(),
      };
      await supabaseRequest(env, "director_notification_settings?on_conflict=id", {
        method: "POST", headers: { prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify(update),
      });
      return json({ success: true, settings: { ...update, membership_position: director.membership_position } });
    }
    if (request.method === "PATCH") {
      const input = await request.json().catch(() => null);
      const id = clean(input?.id, 50);
      const rows = await supabaseRequest(env, `notification_outbox?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (!rows?.[0]) return json({ error: "Notification record not found." }, 404);
      return json({ notification: rows[0] });
    }
    return json({ error: "Method not allowed." }, 405);
  } catch (error) {
    return json({ error: error.message || "Could not manage Director notifications." }, 502);
  }
}

async function adminSmsSettings(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(key => !env[key]);
  if (missing.length) return json({ error: "SMS settings are not configured on the Worker.", missing }, 503);
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;
  try {
    if (request.method === "GET") {
      const rows = await supabaseRequest(env, "sms_settings?select=is_enabled,updated_at&limit=1");
      const row = rows?.[0] || {};
      return json({
        isEnabled: row.is_enabled === true,
        provider: "SMSUG",
        configured: Boolean(env.SMSUG_API_KEY),
        senderId: "SMSUG",
        senderIdConfigured: true,
        environment: "production",
        supabaseProjectRef: new URL(env.SUPABASE_URL).hostname.split(".")[0],
        updatedAt: row.updated_at || null,
      });
    }
    if (request.method !== "PATCH") return json({ error: "Method not allowed." }, 405);
    const input = await request.json().catch(() => null);
    if (!input || typeof input !== "object") return json({ error: "Invalid settings." }, 400);
    const update = { id: 1, is_enabled: input.isEnabled === true, updated_by: access.user.id, updated_at: new Date().toISOString() };
    await supabaseRequest(env, "sms_settings?on_conflict=id", {
      method: "POST",
      headers: { prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(update),
    });
    return json({ success: true, isEnabled: update.is_enabled, provider: "SMSUG", message: "SMS settings saved." });
  } catch (error) {
    return json({ error: error.message || "Could not update SMS settings." }, 502);
  }
}

async function adminSmsApi(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(key => !env[key]);
  if (missing.length) return json({ error: "SMS administration is not configured on the Worker.", missing }, 503);
  const access = await requireSmsAdmin(request, env);
  if (access.error) return access.error;

  if (request.method === "GET") {
    if (new URL(request.url).searchParams.get("view") === "balance") {
      if (!env.SMSUG_API_KEY) return json({ error: "SMSUG API access is not configured." }, 503);
      try {
        const wallet = await smsugRequest(env, "/balance");
        return json({
          balance: wallet.balance ?? null,
          balanceCurrency: wallet.currency || "UGX",
          ratesPerSms: wallet.rates_per_sms || {},
          balanceUpdatedAt: new Date().toISOString(),
        });
      } catch (error) {
        return json({ error: error.message || "Could not refresh SMSUG wallet balance." }, 502);
      }
    }
    try {
      const [recipients, historyRows, settings] = await Promise.all([
        supabaseRequest(env, "profiles?select=id,phone,membership_position&sms_opt_in=eq.true&member_status=in.(member,leader)&phone=not.is.null&limit=10000"),
        supabaseRequest(env, "sms_message_logs?select=id,recipient_phone,message,status,provider,provider_message_id,provider_status,provider_cost,provider_response,error_message,created_at&order=created_at.desc&limit=100"),
        supabaseRequest(env, "sms_settings?select=is_enabled&limit=1"),
      ]);
      const history = await refreshSmsugHistory(env, historyRows || []);
      let balance = null;
      let balanceCurrency = "UGX";
      let ratesPerSms = {};
      let balanceUpdatedAt = null;
      let balanceError = null;
      if (env.SMSUG_API_KEY) {
        try {
          const wallet = await smsugRequest(env, "/balance");
          balance = wallet.balance ?? null;
          balanceCurrency = wallet.currency || "UGX";
          ratesPerSms = wallet.rates_per_sms || {};
          balanceUpdatedAt = new Date().toISOString();
        } catch (error) {
          balanceError = error.message;
        }
      }
      const validRecipients = [...new Set((recipients || []).map(row => normaliseUgandanMobile(row.phone)).filter(Boolean))];
      const positionPhones = new Map();
      for (const row of recipients || []) {
        const position = clean(row.membership_position, 120);
        const phone = normaliseUgandanMobile(row.phone);
        if (!position || !phone) continue;
        if (!positionPhones.has(position)) positionPhones.set(position, new Set());
        positionPhones.get(position).add(phone);
      }
      const membershipPositionCounts = Object.fromEntries([...positionPhones.entries()].map(([position, phones]) => [position, phones.size]));
      const membershipPositions = Object.keys(membershipPositionCounts).sort((a, b) => a.localeCompare(b));
      return json({
        configured: Boolean(env.SMSUG_API_KEY),
        provider: "SMSUG",
        environment: "production",
        senderId: "SMSUG",
        senderIdConfigured: true,
        balance,
        balanceCurrency,
        ratesPerSms,
        balanceUpdatedAt,
        balanceError,
        supabaseProjectRef: new URL(env.SUPABASE_URL).hostname.split(".")[0],
        smsEnabled: settings?.[0]?.is_enabled === true,
        optedInRecipients: validRecipients.length,
        membershipPositions,
        membershipPositionCounts,
        history,
      });
    } catch (error) {
      return json({ error: error.message || "Could not load SMS Centre." }, 502);
    }
  }

  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!env.SMSUG_API_KEY) return json({
    code: "SMS_PROVIDER_CONFIG_MISSING",
    missing: ["SMSUG_API_KEY"],
    error: "SMSUG API access is not configured. Add SMSUG_API_KEY as a Cloudflare Worker secret.",
  }, 503);

  const smsSettingsRows = await supabaseRequest(env, "sms_settings?select=is_enabled&limit=1");
  if (smsSettingsRows?.[0]?.is_enabled !== true) return json({ error: "SMS sending is disabled. A Super Admin must enable SMS in Settings first." }, 403);
  const input = await request.json().catch(() => null);
  const message = clean(input?.message, 1000);
  const testPhone = input?.testPhone ? normaliseUgandanMobile(input.testPhone) : null;
  if (!message) return json({ error: "Enter a message before sending." }, 400);
  if (message.length > 1000) return json({ error: "Messages must not exceed 1,000 characters." }, 400);
  if (input?.testPhone && !testPhone) return json({ error: "Enter a valid Ugandan test number, such as 07XXXXXXXX or +2567XXXXXXXX." }, 400);

  try {
    let recipients;
    let eligibleCount = 0;
    if (testPhone) {
      recipients = [[testPhone, null]];
    } else {
      const membershipPosition = clean(input?.membershipPosition, 120);
      const membershipFilter = membershipPosition && membershipPosition !== "all"
        ? `&membership_position=eq.${encodeURIComponent(membershipPosition)}`
        : "";
      const profiles = await supabaseRequest(env, `profiles?select=id,phone,membership_position&sms_opt_in=eq.true&member_status=in.(member,leader)&phone=not.is.null${membershipFilter}&limit=10000`);
      const byPhone = new Map();
      for (const profile of profiles || []) {
        const phone = normaliseUgandanMobile(profile.phone);
        if (phone && !byPhone.has(phone)) byPhone.set(phone, profile.id);
      }
      eligibleCount = byPhone.size;
      recipients = [...byPhone.entries()].slice(0, 500);
      if (!recipients.length) return json({ error: "There are no active members or leaders with a valid Ugandan number and SMS consent." }, 400);
    }

    const idempotencyKey = crypto.randomUUID();
    const providerPayload = await smsugRequest(env, "/sms", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        title: testPhone ? "Tidori test SMS" : "Tidori ministry announcement",
        message,
        contacts: recipients.map(([phone]) => phone),
      }),
    });
    if (providerPayload.status !== "success" || !providerPayload.token) {
      throw new Error(providerPayload.message || "SMSUG did not confirm the message submission.");
    }
    const initialState = String(providerPayload.state || "sent").toLowerCase();
    const dbStatus = initialState === "queued" ? "queued" : "sent";
    const logs = recipients.map(([phone]) => ({
      sent_by: access.user.id,
      recipient_phone: phone,
      message,
      status: dbStatus,
      provider: "smsug",
      provider_message_id: providerPayload.token,
      provider_status: initialState,
      provider_cost: null,
      error_message: null,
      provider_response: {
        token: providerPayload.token,
        state: initialState,
        recipients: providerPayload.recipients ?? recipients.length,
        sms_parts: providerPayload.sms_parts ?? null,
        cost: providerPayload.cost ?? null,
        balance: providerPayload.balance ?? null,
        idempotency_key: idempotencyKey,
      },
    }));
    await supabaseRequest(env, "sms_message_logs", {
      method: "POST",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify(logs),
    });
    return json({
      success: true,
      total: recipients.length,
      accepted: recipients.length,
      failed: 0,
      capped: !testPhone && eligibleCount > recipients.length,
      test: Boolean(testPhone),
      token: providerPayload.token,
      state: initialState,
      cost: providerPayload.cost ?? null,
      balance: providerPayload.balance ?? null,
      message: testPhone
        ? `Test SMS to ${testPhone} accepted by SMSUG; delivery is still being confirmed.`
        : `SMSUG accepted the campaign for ${recipients.length} recipients. Delivery status will update as reports arrive.`,
    });
  } catch (error) {
    console.error("Tidori SMSUG campaign failed:", error);
    return json({ error: error.message || "The SMS campaign could not be completed." }, 502);
  }
}

async function adminUsers(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter((key) => !env[key]);
  if (missing.length) return json({ error: `Worker configuration missing: ${missing.join(", ")}`, missing }, 503);
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;
  const actorId = access.user.id;

  try {
    if (request.method === "GET") {
      const authUsers = [];
      for (let page = 1; page <= 10; page += 1) {
        const result = await authAdminRequest(env, `/admin/users?page=${page}&per_page=100`);
        const batch = Array.isArray(result.users) ? result.users : [];
        authUsers.push(...batch);
        if (batch.length < 100) break;
      }
      const profiles = await supabaseRequest(env, "profiles?select=id,full_name,email,phone,role,member_status,membership_position,created_at");
      const byId = new Map((profiles || []).map((p) => [p.id, p]));
      const users = authUsers.map((authUser) => {
        const p = byId.get(authUser.id) || {};
        return {
          id: authUser.id,
          email: authUser.email || p.email || "",
          full_name: p.full_name || authUser.user_metadata?.full_name || "",
          phone: p.phone || authUser.phone || "",
          role: p.role || "member",
          member_status: p.member_status || "visitor",
          membership_position: p.membership_position || "",
          created_at: p.created_at || authUser.created_at,
          last_sign_in_at: authUser.last_sign_in_at || null,
          email_confirmed_at: authUser.email_confirmed_at || null,
          banned_until: authUser.banned_until || null,
          is_banned: Boolean(authUser.banned_until && new Date(authUser.banned_until) > new Date()),
          providers: (authUser.identities || []).map((identity) => identity.provider),
        };
      });
      return json({ users, total: users.length });
    }

    const input = await request.json().catch(() => null);
    if (!input || typeof input !== "object") return json({ error: "Invalid request body." }, 400);

    if (request.method === "PATCH") {
      const id = clean(input.user_id, 80);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "A valid user ID is required." }, 400);
      if (id === actorId && input.role && input.role !== "super_admin") {
        return json({ error: "You cannot remove your own super administrator access." }, 400);
      }
      const allowedRoles = ["member", "leader", "admin", "super_admin"];
      const allowedStatuses = ["visitor", "member", "leader"];
      if (input.role && !allowedRoles.includes(input.role)) return json({ error: "Invalid account role." }, 400);
      if (input.member_status && !allowedStatuses.includes(input.member_status)) return json({ error: "Invalid membership status." }, 400);

      const profilePatch = {};
      for (const field of ["full_name", "email", "phone", "role", "member_status", "membership_position"]) {
        if (Object.prototype.hasOwnProperty.call(input, field)) {
          if (field === "email") profilePatch[field] = clean(input[field], 200).toLowerCase();
          else if (field === "membership_position") profilePatch[field] = clean(input[field], 120) || null;
          else profilePatch[field] = clean(input[field], field === "full_name" ? 120 : 80);
        }
      }
      if (profilePatch.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profilePatch.email)) return json({ error: "Enter a valid email address." }, 400);
      if (Object.keys(profilePatch).some((key) => ["email", "phone", "full_name"].includes(key))) {
        const currentResult = await authAdminRequest(env, `/admin/users/${encodeURIComponent(id)}`);
        const current = currentResult.user || currentResult;
        await authAdminRequest(env, `/admin/users/${encodeURIComponent(id)}`, "PUT", {
          ...(profilePatch.email ? { email: profilePatch.email } : {}),
          ...(profilePatch.phone !== undefined ? { phone: profilePatch.phone || null } : {}),
          ...(profilePatch.full_name !== undefined ? { user_metadata: { ...(current.user_metadata || {}), full_name: profilePatch.full_name } } : {}),
        });
      }
      if (Object.keys(profilePatch).length) {
        const updated = await supabaseRequest(env, `profiles?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { prefer: "return=representation" },
          body: JSON.stringify(profilePatch),
        });
        if (!updated?.length) return json({ error: "The profile was not updated. Check that this user has a profiles row." }, 404);
      }
      return json({ success: true, message: "User account updated." });
    }

    if (request.method === "POST") {
      const action = clean(input.action, 30);
      const id = clean(input.user_id, 80);
      if (action === "invite") {
        const email = clean(input.email, 200).toLowerCase();
        const fullName = clean(input.full_name, 120);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || fullName.length < 2) return json({ error: "Enter a valid email and full name." }, 400);
        const origin = new URL(request.url).origin;
        const invited = await authAdminRequest(env, `/invite?redirect_to=${encodeURIComponent(`${origin}/profile`)}`, "POST", {
          email,
          data: { full_name: fullName },
        });
        const invitedUser = invited.user || invited;
        if (invitedUser.id) {
          await supabaseRequest(env, "profiles?on_conflict=id", {
            method: "POST",
            headers: { prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify([{
              id: invitedUser.id,
              full_name: fullName,
              email,
              role: "member",
              member_status: "visitor",
            }]),
          });
          await supabaseRequest(env, "account_invitations", {
            method: "POST", headers: { prefer: "return=minimal" },
            body: JSON.stringify([{
              email, role: "member", invited_by: actorId, invited_user_id: invitedUser.id,
              expires_at: new Date(Date.now()+7*24*60*60*1000).toISOString(),
              status: "sent", metadata: { provider: "supabase_auth" },
            }]),
          });
          await recordSecurityAudit(env, { actor_user_id: actorId, subject_user_id: invitedUser.id, event_type: "user_invited", details: { email, assigned_role: "member" } });
        }
        return json({ success: true, message: "Invitation email sent.", user_id: invitedUser.id || null });
      }
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "A valid user ID is required." }, 400);
      if (id === actorId && ["suspend", "delete"].includes(action)) return json({ error: "You cannot suspend or delete your own signed-in account." }, 400);
      if (action === "suspend" || action === "unsuspend") {
        await authAdminRequest(env, `/admin/users/${encodeURIComponent(id)}`, "PUT", { ban_duration: action === "suspend" ? "876000h" : "none" });
        return json({ success: true, message: action === "suspend" ? "Account suspended." : "Account suspension lifted." });
      }
      if (action === "reset_password") {
        const targetResult = await authAdminRequest(env, `/admin/users/${encodeURIComponent(id)}`);
        const target = targetResult.user || targetResult;
        if (!target.email) return json({ error: "This account has no email address for password recovery." }, 400);
        const origin = new URL(request.url).origin;
        await authAdminRequest(env, `/recover?redirect_to=${encodeURIComponent(`${origin}/profile`)}`, "POST", { email: target.email });
        await recordSecurityAudit(env, { actor_user_id: actorId, subject_user_id: id, event_type: "password_recovery_requested", details: { channel: "supabase_auth_email" } });
        return json({ success: true, message: `Password reset email sent to ${target.email}.` });
      }
      if (action === "delete") {
        await authAdminRequest(env, `/admin/users/${encodeURIComponent(id)}`, "DELETE");
        return json({ success: true, message: "User account permanently deleted." });
      }
      return json({ error: "Unsupported user-management action." }, 400);
    }
    return json({ error: "Method not allowed." }, 405);
  } catch (error) {
    return json({ error: error.message || "User management request failed." }, 502);
  }
}


let fcmAccessTokenCache = null;

function base64Url(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemBytes(pem) {
  const body = String(pem).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const binary = atob(body);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function getFcmAccessToken(serviceAccount) {
  if (fcmAccessTokenCache && fcmAccessTokenCache.expiresAt > Date.now() + 60000) return fcmAccessTokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    'pkcs8', pemBytes(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error(result.error_description || 'Could not authenticate with Firebase Cloud Messaging.');
  fcmAccessTokenCache = { token: result.access_token, expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000 };
  return result.access_token;
}

async function sendPushToUsers(env, userIds, title, body, path = '/notifications') {
  if (!env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('FCM_SERVICE_ACCOUNT_JSON is not configured; push notification was not sent.');
    return { sent: 0, configured: false };
  }
  try {
    const ids = [...new Set((userIds || []).filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
    if (!ids.length) return { sent: 0, configured: true };
    const serviceAccount = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON);
    const filter = ids.map(id => `"${id}"`).join(',');
    const devices = await supabaseRequest(env, `push_devices?select=id,token&active=eq.true&user_id=in.(${encodeURIComponent(filter)})`);
    const accessToken = await getFcmAccessToken(serviceAccount);
    let sent = 0;
    for (const device of devices || []) {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: {
          token: device.token,
          notification: { title, body },
          data: { path: typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/notifications', type: 'tidori_alert' },
          android: { priority: 'HIGH', notification: { channel_id: 'tidori_alerts', sound: 'default' } },
        } }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) sent += 1;
      else if (result.error?.details?.some(item => item.errorCode === 'UNREGISTERED')) {
        await supabaseRequest(env, `push_devices?id=eq.${encodeURIComponent(device.id)}`, {
          method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ active: false }),
        }).catch(() => {});
      } else console.error('FCM send failed:', result.error?.message || response.status);
    }
    return { sent, configured: true };
  } catch (error) {
    console.error('Tidori push delivery failed:', error);
    return { sent: 0, configured: true, error: error.message };
  }
}

async function sendPushToAdmins(env, title, body, path = '/admin') {
  try {
    const profiles = await supabaseRequest(env, "profiles?select=id&role=in.(admin,super_admin)");
    return await sendPushToUsers(env, (profiles || []).map(row => row.id), title, body, path);
  } catch (error) {
    console.error('Tidori administrator push lookup failed:', error);
    return { sent: 0, configured: Boolean(env.FCM_SERVICE_ACCOUNT_JSON), error: error.message };
  }
}

async function authenticatePushUser(request, env) {
  const authorization = request.headers.get('authorization') || '';
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return { error: json({ error: 'Sign in to register this device for Tidori alerts.' }, 401) };
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) return { error: json({ error: 'Your Tidori session has expired. Please sign in again.' }, 401) };
  return { user: await response.json() };
}

async function pushDevice(request, env) {
  const missing = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter(key => !env[key]);
  if (missing.length) return json({ error: `Worker configuration missing: ${missing.join(', ')}` }, 503);
  const auth = await authenticatePushUser(request, env);
  if (auth.error) return auth.error;
  const input = await request.json().catch(() => ({}));
  const token = clean(input.token, 4096);
  if (request.method === 'POST') {
    if (token.length < 40) return json({ error: 'A valid Firebase device token is required.' }, 400);
    const platform = ['android', 'ios', 'web'].includes(input.platform) ? input.platform : 'android';
    await supabaseRequest(env, 'push_devices?on_conflict=token', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ user_id: auth.user.id, token, platform, active: true, updated_at: new Date().toISOString() }]),
    });
    return json({ success: true, message: 'This device is registered for Tidori notifications.' });
  }
  if (request.method === 'DELETE') {
    if (!token) return json({ error: 'The device token is required.' }, 400);
    await supabaseRequest(env, `push_devices?user_id=eq.${encodeURIComponent(auth.user.id)}&token=eq.${encodeURIComponent(token)}`, {
      method: 'DELETE', headers: { prefer: 'return=minimal' },
    });
    return json({ success: true });
  }
  return json({ error: 'Method not allowed.' }, 405);
}

async function databasePushEvent(request, env) {
  const expected = String(env.SUPABASE_WEBHOOK_SECRET || '');
  const supplied = request.headers.get('x-tidori-webhook-secret') || '';
  if (!expected || supplied !== expected) return json({ error: 'Unauthorised notification event.' }, 401);
  const payload = await request.json().catch(() => null);
  if (!payload) return json({ error: 'Invalid database event payload.' }, 400);
  const table = clean(payload.table, 80);
  const event = String(payload.type || payload.event || '').toUpperCase();
  const record = payload.record || payload.new || {};
  if (event !== 'INSERT' || !record.id || !['profiles', 'notifications'].includes(table)) {
    return json({ ignored: true, message: 'This database event does not create a Tidori alert.' });
  }
  const eventKey = `${table}:INSERT:${record.id}`;
  const receipts = await supabaseRequest(env, 'push_event_receipts?on_conflict=event_key', {
    method: 'POST',
    headers: { prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify([{ event_key: eventKey, event_type: table }]),
  });
  if (!receipts?.length) return json({ duplicate: true, sent: 0 });
  if (table === 'notifications') {
    const result = await sendPushToUsers(env, [record.user_id], clean(record.title || 'Tidori notification', 160),
      clean(record.body || 'You have a new update.', 1000),
      typeof record.action_path === 'string' ? record.action_path : '/notifications');
    return json({ success: true, sent: result.sent, configured: result.configured });
  }
  const title = table === 'profiles' ? 'New Tidori user registered' : 'New appointment received';
  const message = table === 'profiles'
    ? 'A new user account has been registered.'
    : `A new ${clean(record.appointment_type || 'church', 80)} appointment request has been received.`;
  const result = await sendPushToAdmins(env, title, message, '/admin');
  return json({ success: true, sent: result.sent, configured: result.configured });
}


async function appointmentFees(request, env) {
  const rows = await supabaseRequest(env,
    "pastor_appointment_packages?select=id,tier_code,package_name,amount,currency,is_active&is_active=eq.true&order=tier_code.asc"
  );
  return json({ packages: rows || [] });
}

async function createAppointmentRequest(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(key => !env[key]);
  if (missing.length) return json({ error: "Appointment service is not configured.", missing }, 503);
  const input = await request.json().catch(() => null);
  if (!input) return json({ error: "Invalid appointment request." }, 400);
  const fullName = clean(input.full_name, 120);
  const email = clean(input.email, 200).toLowerCase();
  const phone = clean(input.phone, 40);
  const appointmentType = clean(input.appointment_type || input.service, 160);
  const meetingMode = clean(input.meeting_mode, 20);
  const requestedAt = new Date(input.requested_at);
  const tier = clean(input.package_tier, 12).toLowerCase();
  const billingPeriod = clean(input.billing_period || 'monthly', 12).toLowerCase();
  const universalServices = new Set([
    "Crisis support",
    "Licensed therapist referrals",
    "Benevolence or care ministries (meals, financial help, rides)",
    "Emergency pastoral intervention",
  ]);
  const universal = universalServices.has(appointmentType);
  const modeEntitlements = {
    bronze: ["audio"],
    silver: ["audio", "video"],
    gold: ["audio", "video", "in_person"],
  };
  if (fullName.length < 2 || phone.length < 6 || !appointmentType
      || !["in_person", "audio", "video"].includes(meetingMode)
      || !Number.isFinite(requestedAt.getTime()) || requestedAt.getTime() < Date.now() - 60000) {
    return json({ error: "Complete your name, phone, appointment details and choose a future date and time." }, 400);
  }
  if (!['monthly','annual'].includes(billingPeriod)) return json({ error: 'Choose monthly or annual billing.' }, 400);
  if (!universal && (!modeEntitlements[tier] || !modeEntitlements[tier].includes(meetingMode))) {
    return json({ error: "Your selected package does not include this appointment mode. Please choose an eligible package or meeting method." }, 403);
  }

  let userId = null;
  const accessToken = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (accessToken) {
    const authResponse = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${accessToken}` },
    });
    if (!authResponse.ok) return json({ error: "Your sign-in session has expired. Sign in again." }, 401);
    const authUser = await authResponse.json();
    userId = authUser.id;
  }

  let packageRow = null;
  let amount = 0;
  let currency = "UGX";
  if (!universal) {
    const packages = await supabaseRequest(env,
      `pastor_appointment_packages?select=id,tier_code,amount,currency&tier_code=eq.${encodeURIComponent(tier)}&is_active=eq.true&limit=1`
    );
    packageRow = packages?.[0];
    if (!packageRow) return json({ error: "This appointment package is not currently available. Please contact the church office." }, 409);
    amount = Number(packageRow.amount) * (billingPeriod === 'annual' ? 12 : 1);
    currency = String(packageRow.currency || "UGX").toUpperCase();
  }
  if (amount > 0 && (!email || !/^[^\s@]+@[^\s@]+\\.[^\s@]+$/.test(email))) {
    return json({ error: "A valid email address is required for secure online payment." }, 400);
  }

  const merchantReference = amount > 0 ? `TIDORI-APPT-${crypto.randomUUID()}` : null;
  const rows = await supabaseRequest(env, "appointments", {
    method: "POST",
    headers: { prefer: "return=representation" },
    body: JSON.stringify([{
      user_id: userId, full_name: fullName, email: email || null, phone,
      appointment_type: appointmentType, meeting_mode: meetingMode,
      package_tier: universal ? null : tier, billing_period: universal ? null : billingPeriod,
      requested_at: requestedAt.toISOString(), notes: clean(input.notes, 2000) || null,
      status: "requested", payment_status: "unpaid", fee_amount: amount,
      currency, fee_rule_id: null, pesapal_merchant_reference: merchantReference,
    }]),
  });
  const appointment = rows?.[0];
  if (!appointment?.id) throw new Error("The appointment request could not be saved.");
  await dispatchDirectorEvent(env, {
    event_type: "appointment_requested",
    source_table: "appointments",
    source_id: appointment.id,
    idempotency_key: `appointment_requested:appointments:${appointment.id}`,
    message: `Tidori: NEW APPOINTMENT REQUEST. Applicant: ${clean(fullName,70)}. Service: ${clean(appointmentType,70)}. Meeting: ${clean(meetingMode,20)}. Scheduled: ${kampalaTimestamp(requestedAt)}. Contact: ${clean(phone,25)}. Fee: ${clean(currency,3)} ${Number(amount || 0).toLocaleString()}. Status: requested.`,
    payload: { applicant_name: fullName, phone, appointment_type: appointmentType, meeting_mode: meetingMode, requested_at: requestedAt.toISOString(), fee_amount: amount, currency, payment_status: "unpaid" },
  });
  if (amount === 0) return json({ success: true, appointment_id: appointment.id, fee_amount: 0, currency, free: true });

  try {
    const token = await pesapalToken(env);
    const origin = new URL(request.url).origin;
    const ipnRegistration = await ensurePesapalIpn(env, token, origin);
    const [firstName, ...lastParts] = fullName.split(/\s+/);
    const order = await pesapalCall(env, "/api/Transactions/SubmitOrderRequest", token, {
      id: merchantReference, currency, amount: Number(amount.toFixed(2)),
      description: `Tidori ${tier} appointment: ${appointmentType}`,
      callback_url: `${origin}/api/payments/pesapal/callback`,
      redirect_mode: "PARENT_WINDOW",
      cancellation_url: `${origin}/appointments?payment=cancelled&reference=${encodeURIComponent(merchantReference)}`,
      notification_id: ipnRegistration.ipn_id,
      billing_address: {
        email_address: email, phone_number: phone || undefined, country_code: "UG",
        first_name: firstName, last_name: lastParts.join(" "),
      },
    });
    if (!order.redirect_url || !order.order_tracking_id) throw new Error("Pesapal did not return a checkout link.");
    await supabaseRequest(env, `appointments?id=eq.${encodeURIComponent(appointment.id)}&payment_status=neq.paid`, {
      method: "PATCH", headers: { prefer: "return=minimal" },
      body: JSON.stringify({ pesapal_order_tracking_id: order.order_tracking_id }),
    });
    return json({ success: true, appointment_id: appointment.id, redirect_url: order.redirect_url, reference: merchantReference, fee_amount: amount, currency });
  } catch (error) {
    console.error("Appointment checkout creation failed:", error);
    return json({ error: "Your appointment request was saved, but payment checkout could not start. Please contact the church office with your name and phone number." }, 502);
  }
}

async function requireApplicant(request, env) {
  const token = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { error: json({ error: "Sign in to your Tidori account before applying." }, 401) };
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${token}` },
  });
  if (!response.ok) return { error: json({ error: "Your session has expired. Please sign in again." }, 401) };
  return { user: await response.json() };
}

async function createBursaryPayment(request, env) {
  const missing = requiredEnv(env);
  if (missing.length) return json({ error: `Cloudflare is missing: ${missing.join(", ")}` }, 503);
  const access = await requireApplicant(request, env);
  if (access.error) return access.error;
  const user = access.user;
  const input = await request.json().catch(() => ({}));
  const name = clean(input.name, 120);
  const email = clean(input.email || user.email, 200).toLowerCase();
  const phone = clean(input.phone, 40);
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter the applicant's full name and a valid email." }, 400);
  const existingPending = await supabaseRequest(env, `bursary_applications?select=merchant_reference&applicant_id=eq.${encodeURIComponent(user.id)}&payment_status=eq.pending&application_status=eq.awaiting_payment&limit=1`);
  if (existingPending?.length) return json({ error: "You already have a bursary payment awaiting Pesapal confirmation. Please refresh your application status instead of paying again.", reference: existingPending[0].merchant_reference }, 409);
  const reference = `TIDORI-BURSARY-${crypto.randomUUID()}`;
  const rows = await supabaseRequest(env, "bursary_applications", {
    method: "POST", headers: { prefer: "return=representation" },
    body: JSON.stringify([{ applicant_id: user.id, applicant_name: name, applicant_email: email, applicant_phone: phone || null,
      application_fee: 11000, currency: "UGX", payment_status: "pending", application_status: "awaiting_payment", merchant_reference: reference }]),
  });
  const row = rows?.[0];
  if (!row?.id) throw new Error("Could not create the bursary payment record.");
  try {
    const token = await pesapalToken(env);
    const origin = new URL(request.url).origin;
    const ipn = await ensurePesapalIpn(env, token, origin);
    const [firstName, ...last] = name.split(/\s+/);
    const order = await pesapalCall(env, "/api/Transactions/SubmitOrderRequest", token, {
      id: reference, currency: "UGX", amount: 11000, description: "Tidori Bursary and Scholarship Application Fee",
      callback_url: `${origin}/api/payments/pesapal/callback`, redirect_mode: "PARENT_WINDOW",
      cancellation_url: `${origin}/bursaries?payment=cancelled&reference=${encodeURIComponent(reference)}`,
      notification_id: ipn.ipn_id,
      billing_address: { email_address: email, phone_number: phone || undefined, country_code: "UG", first_name: firstName, last_name: last.join(" ") },
    });
    if (!order.redirect_url || !order.order_tracking_id) throw new Error("Pesapal did not return a checkout link.");
    await supabaseRequest(env, `bursary_applications?id=eq.${encodeURIComponent(row.id)}`, {
      method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ pesapal_order_tracking_id: order.order_tracking_id }),
    });
    return json({ redirect_url: order.redirect_url, reference });
  } catch (error) {
    await supabaseRequest(env, `bursary_applications?id=eq.${encodeURIComponent(row.id)}`, {
      method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ payment_status: "failed" }),
    }).catch(() => {});
    throw error;
  }
}

async function bursaryApplicantApi(request, env) {
  const access = await requireApplicant(request, env);
  if (access.error) return access.error;
  const user = access.user;
  if (request.method === "GET") {
    const rows = await supabaseRequest(env, `bursary_applications?select=*&applicant_id=eq.${encodeURIComponent(user.id)}&order=created_at.desc`);
    return json({ applications: rows || [], temporary_access: false, payment_required: true });
  }
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object") return json({ error: "Invalid application data." }, 400);
  const id = clean(input.application_id, 50);
  const rows = await supabaseRequest(env, `bursary_applications?select=id,payment_status,application_status&id=eq.${encodeURIComponent(id)}&applicant_id=eq.${encodeURIComponent(user.id)}&limit=1`);
  const application = rows?.[0];
  if (!application) return json({ error: "Application not found." }, 404);
  if (application.payment_status !== "paid") return json({ error: "Payment of the UGX 11,000 bursary application fee must be verified before the application form can be accessed or submitted." }, 402);

  const required = ["applicant_name","class_applied_for","level_applied_for","region","district","county","subcounty","parish","village","former_school","stipulated_results","first_choice","option_one","option_two","national_id_number","national_id_document_path","passport_photo_path"];
  for (const field of required) if (!clean(input[field], 500)) return json({ error: `Please complete ${field.replaceAll("_", " ")}.` }, 400);
  const contactType = clean(input.responsible_contact_type, 20);
  if (!["parents","guardian"].includes(contactType)) return json({ error: "Choose whether the responsible contact is a parent or guardian." }, 400);
  const applicantPhone = input.applicant_phone ? normaliseUgandanMobile(input.applicant_phone) : null;
  if (input.applicant_phone && !applicantPhone) return json({ error: "Enter a valid applicant phone number or leave it blank." }, 400);
  const contacts = [];
  if (applicantPhone) contacts.push({ role: "applicant", phone: applicantPhone });
  if (contactType === "parents") {
    const p1Name = clean(input.parent1_name, 160);
    const p1Phone = normaliseUgandanMobile(input.parent1_phone);
    const p2Name = clean(input.parent2_name, 160);
    const p2Phone = normaliseUgandanMobile(input.parent2_phone);
    if (!p1Name || !p1Phone) return json({ error: "Enter at least one parent's name and phone number." }, 400);
    if ((p2Name && !p2Phone) || (!p2Name && p2Phone)) return json({ error: "If you add a second parent, enter both their name and phone number." }, 400);
    if (!p1Phone) return json({ error: "Enter a valid first parent's phone number." }, 400);
    contacts.push({ role: "parent_1", phone: p1Phone });
    if (p2Phone) contacts.push({ role: "parent_2", phone: p2Phone });
  } else {
    const guardianName = clean(input.guardian_name, 160);
    const guardianPhone = normaliseUgandanMobile(input.guardian_contact);
    if (!guardianName || !guardianPhone) return json({ error: "Enter the guardian's name and a valid phone number." }, 400);
    contacts.push({ role: "guardian", phone: guardianPhone });
  }
  for (const contact of contacts) {
    const verified = await supabaseRequest(env,
      `verified_contacts?select=id&application_id=eq.${encodeURIComponent(id)}&contact_role=eq.${contact.role}&phone_e164=eq.${encodeURIComponent(contact.phone)}&limit=1`);
    if (!verified?.length) {
      const label = contact.role.replaceAll("_", " ");
      return json({ error: `Verify the ${label} phone number before submitting the application.` }, 400);
    }
  }
  const nationalId = clean(input.national_id_number, 20).toUpperCase().replace(/\s/g, "");
  if (!/^[A-Z0-9]{8,20}$/.test(nationalId)) return json({ error: "Enter a valid National Identification Number." }, 400);
  const patch = {};
  for (const field of required) patch[field] = field === "national_id_number" ? nationalId : clean(input[field], field === "stipulated_results" ? 3000 : 500);
  patch.responsible_contact_type = contactType;
  patch.applicant_phone = applicantPhone;
  if (contactType === "parents") {
    patch.parent1_name = clean(input.parent1_name, 160);
    patch.parent1_phone = normaliseUgandanMobile(input.parent1_phone);
    patch.parent2_name = clean(input.parent2_name, 160) || null;
    patch.parent2_phone = normaliseUgandanMobile(input.parent2_phone) || null;
    patch.guardian_name = null; patch.guardian_contact = null; patch.guardian_email = null;
  } else {
    patch.guardian_name = clean(input.guardian_name, 160);
    patch.guardian_contact = normaliseUgandanMobile(input.guardian_contact);
    patch.guardian_email = clean(input.guardian_email, 200) || null;
    patch.parent1_name = null; patch.parent1_phone = null; patch.parent2_name = null; patch.parent2_phone = null;
  }
  for (const field of ["applicant_photo_url","national_id_document_path","passport_photo_path"]) if (input[field] !== undefined) patch[field] = clean(input[field], 500) || null;
  patch.application_status = "submitted";
  patch.submitted_at = new Date().toISOString();
  const updated = await supabaseRequest(env, `bursary_applications?id=eq.${encodeURIComponent(id)}&applicant_id=eq.${encodeURIComponent(user.id)}&payment_status=eq.paid`, {
    method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify(patch),
  });
  if (updated?.[0]) {
    await dispatchDirectorEvent(env, {
      event_type: "application_submitted", source_table: "bursary_applications", source_id: id,
      idempotency_key: `application_submitted:bursary_applications:${id}`,
      message: `Tidori: New bursary application received. Applicant: ${clean(patch.applicant_name,80)}. Ref: ${clean(updated[0].application_serial || updated[0].merchant_reference,50)}. Programme: ${clean(patch.class_applied_for,50)} / ${clean(patch.level_applied_for,50)}. ${kampalaTimestamp(patch.submitted_at)}. Please review the admin dashboard.`,
      payload: { applicant_name: patch.applicant_name, application_id: id, application_reference: updated[0].application_serial || updated[0].merchant_reference },
    });
  }
  return json({ success: Boolean(updated?.length), application: updated?.[0] || null });
}

async function verifyPayment(env, trackingId, merchantReference) {
  const token = await pesapalToken(env);
  const url = new URL(`${pesapalBase(env)}/api/Transactions/GetTransactionStatus`);
  url.searchParams.set("orderTrackingId", trackingId);
  const response = await fetch(url, { headers: { accept: "application/json", authorization: `Bearer ${token}` } });
  const data = await response.json();
  // Pesapal's documented successful response may still contain an
  // "error" object whose fields are all null. Only treat it as an error
  // when it actually contains an error code/type/message.
  const apiError = data?.error && (
    data.error.message || data.error.code || data.error.error_type || data.error.type
  );
  if (!response.ok || apiError || String(data.merchant_reference || "") !== merchantReference) {
    const reason = apiError
      ? String(data.error.message || data.error.code || data.error.error_type || data.error.type)
      : !response.ok
        ? `Pesapal status request failed with HTTP ${response.status}.`
        : "Pesapal returned a different merchant reference.";
    console.error("Pesapal status verification rejected:", {
      trackingId,
      merchantReference,
      httpStatus: response.status,
      returnedMerchantReference: data?.merchant_reference || null,
      apiError: apiError || null,
      reason,
    });
    throw new Error(reason);
  }

  const status = String(data.payment_status_description || data.status_description || data.status || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  const statusCode = Number(data.status_code ?? data.payment_status_code ?? data.status);
  const paymentStatus = ["COMPLETED", "COMPLETE", "SUCCESS", "SUCCESSFUL", "PAID"].includes(status) || statusCode === 1
    ? "paid"
    : ["FAILED", "INVALID"].includes(status) || statusCode === 2
      ? "failed"
      : ["REVERSED", "REFUNDED"].includes(status) || statusCode === 3
        ? "reversed"
        : "pending";

  // Pesapal can report the amount collected in a different currency after
  // its payment-channel conversion. Keep the Tidori order amount/currency as
  // the source record, but accept a completed provider conversion only when
  // the exact merchant reference and saved tracking ID have already matched.
  // For same-currency payments, continue requiring the amount to match.
  const parseProviderAmount = (value) => {
    const normalized = typeof value === "string" ? value.replace(/,/g, "").trim() : value;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : NaN;
  };
  const comparePesapalAmount = (providerAmount, providerCurrency, expectedAmount, expectedCurrency) => {
    const actualAmount = parseProviderAmount(providerAmount);
    const expected = parseProviderAmount(expectedAmount);
    const actualCurrency = String(providerCurrency || "").trim().toUpperCase();
    const expectedCode = String(expectedCurrency || "").trim().toUpperCase();
    const supported = new Set(["UGX", "USD", "EUR", "GBP", "KES", "TZS", "RWF", "MWK", "ZMW"]);
    const validAmounts = Number.isFinite(actualAmount) && actualAmount > 0 && Number.isFinite(expected) && expected > 0;
    if (!validAmounts) return { matches: false, converted: false };
    if ((!actualCurrency || actualCurrency === expectedCode) && Math.abs(actualAmount - expected) <= 0.01) {
      return { matches: true, converted: false };
    }
    if (actualCurrency && actualCurrency !== expectedCode && supported.has(actualCurrency) && paymentStatus === "paid") {
      return { matches: true, converted: true };
    }
    return { matches: false, converted: false };
  };

  if (merchantReference.startsWith("TIDORI-BURSARY-")) {
    const records = await supabaseRequest(env, `bursary_applications?select=id,applicant_name,applicant_phone,application_fee,currency,payment_status,pesapal_order_tracking_id&merchant_reference=eq.${encodeURIComponent(merchantReference)}&limit=1`);
    const application = records?.[0];
    if (!application) throw new Error("No matching bursary application payment exists.");
    if (application.pesapal_order_tracking_id && application.pesapal_order_tracking_id !== trackingId) throw new Error("This bursary reference is already linked to a different Pesapal transaction.");
    const amountCheck = Number(application.application_fee) === 11000
      && String(application.currency || "").toUpperCase() === "UGX"
      ? comparePesapalAmount(data.amount, data.currency, application.application_fee, application.currency)
      : { matches: false, converted: false };
    const amountMatches = amountCheck.matches;
    if (!amountMatches) console.error("Pesapal bursary amount/currency requires review:", {
      trackingId, merchantReference, pesapalAmount: data.amount ?? null,
      pesapalCurrency: data.currency ?? null, recordedAmount: application.application_fee ?? null,
      recordedCurrency: application.currency ?? null, pesapalStatus: paymentStatus,
    });
    const updated = await supabaseRequest(env, `bursary_applications?id=eq.${encodeURIComponent(application.id)}&payment_status=neq.paid`, {
      method: "PATCH", headers: { prefer: "return=representation" },
      body: JSON.stringify({
        // A completed status with a mismatched amount must never be recorded as paid.
        payment_status: amountMatches ? paymentStatus : "pending",
        pesapal_order_tracking_id: trackingId,
        paid_at: amountMatches && paymentStatus === "paid" ? (data.created_date || new Date().toISOString()) : null,
        application_serial: amountMatches && paymentStatus === "paid"
          ? `TMB-${new Date().getFullYear()}-${application.id.slice(0,8).toUpperCase()}`
          : null,
      }),
    });
    if (amountMatches && ["paid","failed","reversed"].includes(paymentStatus)) {
      const eventType = paymentStatus === "paid" ? "payment_succeeded" : paymentStatus === "failed" ? "payment_failed" : "payment_reversed";
      await dispatchDirectorEvent(env, {
        event_type: eventType, source_table: "bursary_applications", source_id: application.id,
        idempotency_key: `${eventType}:bursary_applications:${application.id}:${trackingId}`,
        message: `Tidori finance: ${paymentStatus === "paid" ? "PAYMENT RECEIVED" : paymentStatus.toUpperCase()}. Service: Bursary application fee. Payer: ${clean(application.applicant_name,70)}. Amount: ${data.currency} ${Number(data.amount).toLocaleString()}. Method: ${clean(data.payment_method || "Pesapal",50)}. Ref: ${clean(data.confirmation_code || merchantReference,70)}. ${kampalaTimestamp(data.created_date || new Date())}.`,
        payload: { service: "Bursary application fee", payer: application.applicant_name, amount: data.amount, currency: data.currency, payment_method: data.payment_method || "Pesapal", reference: merchantReference, status: paymentStatus },
      });
      if (paymentStatus === "paid") await sendPayerPaymentConfirmation(env, {
        phone: application.applicant_phone, name: application.applicant_name,
        service: "Bursary application fee", amount: data.amount, currency: data.currency,
        reference: data.confirmation_code || merchantReference,
        idempotencyKey: `payer_payment_confirmed:bursary_applications:${application.id}:${trackingId}`,
      });
    }
    return { paymentStatus: amountMatches ? paymentStatus : "pending", pesapalStatus: paymentStatus,
      amount: data.amount, currency: data.currency, bursary: true, updated: Boolean(updated?.length),
      amountMatches, currencyConverted: amountCheck.converted, requiresReview: !amountMatches };
  }

  if (merchantReference.startsWith("TIDORI-APPT-")) {
    const records = await supabaseRequest(env,
      `appointments?select=id,full_name,phone,appointment_type,fee_amount,currency,payment_status,pesapal_order_tracking_id&pesapal_merchant_reference=eq.${encodeURIComponent(merchantReference)}&limit=1`
    );
    const appointment = records?.[0];
    if (!appointment) throw new Error("No matching appointment payment record exists.");
    if (appointment.pesapal_order_tracking_id && appointment.pesapal_order_tracking_id !== trackingId) throw new Error("This appointment reference is already linked to a different Pesapal transaction.");
    const amountCheck = comparePesapalAmount(data.amount, data.currency, appointment.fee_amount, appointment.currency || "UGX");
    const amountMatches = amountCheck.matches;
    if (!amountMatches) console.error("Pesapal appointment amount/currency requires review:", {
      trackingId, merchantReference, pesapalAmount: data.amount ?? null,
      pesapalCurrency: data.currency ?? null, recordedAmount: appointment.fee_amount ?? null,
      recordedCurrency: appointment.currency ?? null, pesapalStatus: paymentStatus,
    });
    const updated = await supabaseRequest(env,
      `appointments?id=eq.${encodeURIComponent(appointment.id)}`,
      { method: "PATCH", headers: { prefer: "return=representation" },
        body: JSON.stringify({
          // Appointment payment_status uses the schema's unpaid/paid/waived values.
          // Preserve the actual Pesapal result in the response, but keep non-paid
          // transactions in the database's supported "unpaid" state.
          payment_status: amountMatches && paymentStatus === "paid" ? "paid" : "unpaid",
          pesapal_order_tracking_id: trackingId,
          paid_at: amountMatches && paymentStatus === "paid" ? (data.created_date || new Date().toISOString()) : null,
          ...(data.payment_method ? { payment_method: clean(data.payment_method, 80) } : {}),
          ...(data.confirmation_code ? { payment_reference: clean(data.confirmation_code, 120) } : {}),
        }) }
    );
    if (amountMatches && ["paid","failed","reversed"].includes(paymentStatus)) {
      const eventType = paymentStatus === "paid" ? "payment_succeeded" : paymentStatus === "failed" ? "payment_failed" : "payment_reversed";
      await dispatchDirectorEvent(env, {
        event_type: eventType, source_table: "appointments", source_id: appointment.id,
        idempotency_key: `${eventType}:appointments:${appointment.id}:${trackingId}`,
        message: `Tidori finance: ${paymentStatus === "paid" ? "PAYMENT RECEIVED" : paymentStatus.toUpperCase()}. Service: Pastor appointment — ${clean(appointment.appointment_type,50)}. Payer: ${clean(appointment.full_name,70)}. Amount: ${data.currency} ${Number(data.amount).toLocaleString()}. Method: ${clean(data.payment_method || "Pesapal",50)}. Ref: ${clean(data.confirmation_code || merchantReference,70)}. ${kampalaTimestamp(data.created_date || new Date())}.`,
        payload: { service: "Pastor appointment", payer: appointment.full_name, amount: data.amount, currency: data.currency, payment_method: data.payment_method || "Pesapal", reference: merchantReference, status: paymentStatus },
      });
      if (paymentStatus === "paid") await sendPayerPaymentConfirmation(env, {
        phone: appointment.phone, name: appointment.full_name,
        service: `Pastor appointment — ${appointment.appointment_type}`, amount: data.amount, currency: data.currency,
        reference: data.confirmation_code || merchantReference,
        idempotencyKey: `payer_payment_confirmed:appointments:${appointment.id}:${trackingId}`,
      });
    }
    return { paymentStatus: amountMatches ? paymentStatus : "pending", pesapalStatus: paymentStatus,
      amount: data.amount, currency: data.currency, paymentMethod: data.payment_method,
      appointment: true, updated: Boolean(updated?.length), amountMatches, currencyConverted: amountCheck.converted, requiresReview: !amountMatches };
  }

  const records = await supabaseRequest(env,
    `donation_pledges?select=id,name,phone,amount,currency,pesapal_amount,exchange_rate_used,status,pesapal_order_tracking_id&merchant_reference=eq.${encodeURIComponent(merchantReference)}&limit=1`
  );
  const donation = records?.[0];
  if (!donation) throw new Error("No matching donation record exists for this Pesapal transaction.");
  if (donation.pesapal_order_tracking_id && donation.pesapal_order_tracking_id !== trackingId) throw new Error("This donation reference is already linked to a different Pesapal transaction.");
  // The order reference and tracking ID are verified above. Same-currency
  // payments must still match the recorded donation amount; a completed
  // provider-side currency conversion is accepted and retained in the result.
  const expectedCollectedAmount = donation.pesapal_amount != null
    ? Number(donation.pesapal_amount)
    : String(donation.currency || "UGX").toUpperCase() === "UGX" ? Number(donation.amount) : NaN;
  const providerDonationAmount = Number(typeof data.amount === "string" ? data.amount.replace(/,/g, "").trim() : data.amount);
  const providerDonationCurrency = String(data.currency || "").trim().toUpperCase();
  // Tidori now submits every donation in UGX, so donation verification is
  // intentionally strict: require UGX and the exact saved checkout amount.
  const amountMatches = providerDonationCurrency === "UGX"
    && Number.isFinite(providerDonationAmount)
    && Number.isFinite(expectedCollectedAmount)
    && expectedCollectedAmount > 0
    && Math.abs(providerDonationAmount - expectedCollectedAmount) <= 0.01;
  const amountCheck = { matches: amountMatches, converted: false };
  if (!amountMatches) console.error("Pesapal donation amount/currency requires review:", {
    trackingId, merchantReference, pesapalAmount: data.amount ?? null,
    pesapalCurrency: data.currency ?? null, recordedAmount: donation.amount ?? null,
    recordedCurrency: donation.currency ?? null, pesapalStatus: paymentStatus,
  });
  const updated = await supabaseRequest(env,
    `donation_pledges?id=eq.${encodeURIComponent(donation.id)}${paymentStatus === "paid" ? "&status=neq.paid" : ""}`,
    {
      method: "PATCH",
      headers: { prefer: "return=representation" },
      body: JSON.stringify({
        // A mismatched amount is review-required, never a successful donation.
        status: amountMatches ? paymentStatus : "pending",
        pesapal_order_tracking_id: trackingId,
        payment_method: clean(data.payment_method, 80) || null,
        confirmation_code: clean(data.confirmation_code, 120) || null,
        paid_at: amountMatches && paymentStatus === "paid" ? (data.created_date || new Date().toISOString()) : null,
      }),
    }
  );
  // Notify only after the provider reference and collected amount are verified.
  if (amountMatches && ["paid","failed","reversed"].includes(paymentStatus)) {
    const eventType = paymentStatus === "paid" ? "payment_succeeded" : paymentStatus === "failed" ? "payment_failed" : "payment_reversed";
    await dispatchDirectorEvent(env, {
      event_type: eventType, source_table: "donation_pledges", source_id: donation.id,
      idempotency_key: `${eventType}:donation_pledges:${donation.id}:${trackingId}`,
      message: `Tidori finance: ${paymentStatus === "paid" ? "PAYMENT RECEIVED" : paymentStatus.toUpperCase()}. Service: Donation / giving. Payer: ${clean(donation.name,70)}. Amount: ${data.currency} ${Number(data.amount).toLocaleString()}. Method: ${clean(data.payment_method || "Pesapal",50)}. Ref: ${clean(data.confirmation_code || merchantReference,70)}. ${kampalaTimestamp(data.created_date || new Date())}.`,
      payload: { service: "Donation / giving", payer: donation.name, amount: data.amount, currency: data.currency, payment_method: data.payment_method || "Pesapal", reference: merchantReference, status: paymentStatus },
    });
    if (paymentStatus === "paid") await sendPayerPaymentConfirmation(env, {
      phone: donation.phone, name: donation.name, service: "Donation / giving",
      amount: data.amount, currency: data.currency, reference: data.confirmation_code || merchantReference,
      idempotencyKey: `payer_payment_confirmed:donation_pledges:${donation.id}:${trackingId}`,
    });
    if (paymentStatus === "paid" && updated?.length) await sendPushToAdmins(env, 'Successful Tidori payment', `${data.currency} ${Number(data.amount).toLocaleString()} donation received and verified.`, '/admin');
  }
  return { paymentStatus: amountMatches ? paymentStatus : "pending", pesapalStatus: paymentStatus,
    amount: data.amount, currency: data.currency, paymentMethod: data.payment_method,
    amountMatches, currencyConverted: amountCheck.converted, requiresReview: !amountMatches };
}

function usdToUgxRate(env) {
  const rate = Number(String(env.USD_TO_UGX_RATE || "").trim());
  return Number.isFinite(rate) && rate > 0 ? Number(rate.toFixed(4)) : null;
}

async function publicGivingExchangeRate(env) {
  const rate = usdToUgxRate(env);
  if (!rate) return json({ error: "USD giving is temporarily unavailable. Please contact Tidori Ministries." }, 503);
  return json({ base: "USD", quote: "UGX", rate, configured: true });
}

async function createPayment(request, env) {
  const missing = requiredEnv(env);
  if (missing.length) return json({ error: `Cloudflare is missing: ${missing.join(", ")}` }, 503);

  const input = await request.json().catch(() => null);
  if (!input) return json({ error: "Invalid request body." }, 400);
  const name = clean(input.name, 120);
  const email = clean(input.email, 200).toLowerCase();
  const phone = clean(input.phone, 40);
  const amount = Number(input.amount);
  const projectId = input.project_id && /^[0-9a-f-]{36}$/i.test(input.project_id) ? input.project_id : null;

  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Enter your name and a valid email address." }, 400);
  }
  // Donors choose their own giving amount; presets in the form are suggestions,
  // not fixed tiers. Enforce only a positive, finite amount here.
  if (!Number.isFinite(amount) || amount <= 0) {
    return json({ error: "Enter a valid donation amount greater than zero." }, 400);
  }

  const currency = clean(input.currency || "UGX", 3).toUpperCase();
  if (!["UGX", "USD"].includes(currency)) return json({ error: "Giving is currently available in UGX or USD." }, 400);
  if (currency === "UGX" && !Number.isInteger(amount)) return json({ error: "Enter UGX donations as whole shillings." }, 400);
  if (currency === "USD" && Math.abs(amount - Number(amount.toFixed(2))) > 0.000001) return json({ error: "Enter USD donations to a maximum of two decimal places." }, 400);
  const donorAmount = currency === "USD" ? Number(amount.toFixed(2)) : amount;
  const rate = currency === "USD" ? usdToUgxRate(env) : null;
  if (currency === "USD" && !rate) return json({ error: "USD giving is temporarily unavailable because the exchange rate has not been configured." }, 503);
  const pesapalAmount = currency === "USD" ? Math.round(donorAmount * rate) : Math.round(donorAmount);
  if (!Number.isSafeInteger(pesapalAmount) || pesapalAmount <= 0) return json({ error: "The converted donation amount is outside the supported range." }, 400);
  const pesapalCurrency = "UGX";
  const merchantReference = `TIDORI-${crypto.randomUUID()}`;
  const [firstName, ...lastParts] = name.split(/\s+/);
  const lastName = lastParts.join(" ");

  const rows = await supabaseRequest(env, "donation_pledges", {
    method: "POST",
    headers: { prefer: "return=representation" },
    body: JSON.stringify([{
      name, email, amount: currency === "USD" ? donorAmount : Number(donorAmount.toFixed(0)), project_id: projectId,
      status: "pending", currency, merchant_reference: merchantReference, phone: phone || null,
      pesapal_amount: pesapalAmount, exchange_rate_used: rate,
    }]),
  });
  if (!rows?.[0]?.id) throw new Error("Could not save your donation record.");

  try {
    const token = await pesapalToken(env);
    const origin = new URL(request.url).origin;
    const ipnRegistration = await ensurePesapalIpn(env, token, origin);
    const notificationId = ipnRegistration.ipn_id;
    const order = await pesapalCall(env, "/api/Transactions/SubmitOrderRequest", token, {
      id: merchantReference,
      currency: pesapalCurrency,
      amount: pesapalAmount,
      description: "Donation to Tidori Ministries",
      callback_url: `${origin}/api/payments/pesapal/callback`,
      redirect_mode: "PARENT_WINDOW",
      cancellation_url: `${origin}/give?payment=cancelled&reference=${encodeURIComponent(merchantReference)}`,
      notification_id: notificationId,
      billing_address: {
        email_address: email,
        phone_number: phone || undefined,
        country_code: "UG",
        first_name: firstName,
        last_name: lastName,
      },
    });
    if (!order.redirect_url || !order.order_tracking_id) throw new Error("Pesapal did not return a checkout link.");
    await supabaseRequest(env,
      `donation_pledges?id=eq.${encodeURIComponent(rows[0].id)}`,
      {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify({ pesapal_order_tracking_id: order.order_tracking_id }),
      }
    );
    return json({ redirect_url: order.redirect_url, reference: merchantReference });
  } catch (error) {
    await supabaseRequest(env,
      `donation_pledges?id=eq.${encodeURIComponent(rows[0].id)}`,
      { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ status: "failed" }) }
    ).catch(() => {});
    throw error;
  }
}


async function handleNotification(request, env, isCallback) {
  const url = new URL(request.url);
  let payload = Object.fromEntries(url.searchParams.entries());
  if (request.method === "POST") {
    const type = request.headers.get("content-type") || "";
    if (type.includes("application/json")) payload = { ...payload, ...(await request.json().catch(() => ({}))) };
    else if (type.includes("application/x-www-form-urlencoded")) payload = { ...payload, ...Object.fromEntries(new URLSearchParams(await request.text())) };
  }
  const trackingId = clean(payload.OrderTrackingId || payload.orderTrackingId, 100);
  const merchantReference = clean(payload.OrderMerchantReference || payload.orderMerchantReference, 100);
  const notificationType = clean(payload.OrderNotificationType || payload.orderNotificationType, 40) || (isCallback ? "CALLBACKURL" : "IPNCHANGE");
  const source = isCallback ? "callback" : "ipn";

  // Record delivery separately from verification so we can distinguish a
  // missing Pesapal notification from a status-query or database failure.
  console.info("Pesapal notification received:", {
    source,
    method: request.method,
    notificationType,
    hasTrackingId: Boolean(trackingId),
    hasMerchantReference: Boolean(merchantReference),
    trackingId: trackingId || null,
    merchantReference: merchantReference || null,
  });

  let result = null;
  try {
    if (!trackingId || !merchantReference) {
      throw new Error("Pesapal notification is missing OrderTrackingId or OrderMerchantReference.");
    }
    result = await verifyPayment(env, trackingId, merchantReference);
    console.info("Pesapal notification processed:", {
      source,
      notificationType,
      trackingId,
      merchantReference,
      paymentStatus: result.paymentStatus,
      updated: result.updated ?? null,
      category: result.bursary ? "bursary" : result.appointment ? "appointment" : "donation",
    });
  } catch (error) {
    // Never log donor names, email addresses or phone numbers.
    console.error("Pesapal payment verification failed:", {
      source,
      notificationType,
      trackingId: trackingId || null,
      merchantReference: merchantReference || null,
      error: error?.message || String(error),
    });
    if (!isCallback) return json({
      orderNotificationType: notificationType,
      orderTrackingId: trackingId,
      orderMerchantReference: merchantReference,
      status: 500,
    }, 500);
  }
  if (isCallback) {
    const status = result?.paymentStatus || "processing";
    const destination = merchantReference.startsWith("TIDORI-APPT-") ? "/appointments" : merchantReference.startsWith("TIDORI-BURSARY-") ? "/bursaries" : "/give";
    return Response.redirect(`${url.origin}${destination}?payment=${encodeURIComponent(status)}&reference=${encodeURIComponent(merchantReference)}`, 302);
  }
  return json({
    orderNotificationType: notificationType,
    orderTrackingId: trackingId,
    orderMerchantReference: merchantReference,
    status: result ? 200 : 500,
  }, result ? 200 : 500);
}


async function adminFinanceBursaries(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(key => !env[key]);
  if (missing.length) return json({ error: "Finance data service is not configured.", missing }, 503);
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;

  try {
    // The bursary table deliberately denies browser-level access because it
    // contains applicants' identity documents and other sensitive records.
    // Return only the minimum financial fields needed by the Finance screen.
    const [paid, pending] = await Promise.all([
      supabaseRequest(env, "bursary_applications?select=id,applicant_name,application_fee,currency,payment_status,paid_at,created_at,merchant_reference&payment_status=eq.paid&order=paid_at.desc&limit=1000"),
      supabaseRequest(env, "bursary_applications?select=id,applicant_name,application_fee,currency,payment_status,created_at,merchant_reference&payment_status=eq.pending&application_status=eq.awaiting_payment&order=created_at.desc&limit=100"),
    ]);
    return json({ bursaries: paid || [], pendingBursaries: pending || [] });
  } catch (error) {
    console.error("Super administrator finance bursary load failed:", error);
    return json({ error: "Could not load bursary finance records." }, 502);
  }
}

async function reconcilePesapalPayment(request, env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "PESAPAL_CONSUMER_KEY", "PESAPAL_CONSUMER_SECRET"].filter(key => !env[key]);
  if (missing.length) return json({ error: "Payment verification is not configured.", missing }, 503);
  const access = await requireSuperAdmin(request, env);
  if (access.error) return access.error;
  const input = await request.json().catch(() => ({}));
  const reference = clean(input.reference, 120);
  if (!/^TIDORI-(?:(?:APPT|BURSARY)-)?[0-9a-f-]{36}$/i.test(reference)) return json({ error: "Invalid Tidori payment reference." }, 400);
  try {
    let trackingId = "";
    if (reference.startsWith("TIDORI-APPT-")) {
      const rows = await supabaseRequest(env, `appointments?select=pesapal_order_tracking_id&pesapal_merchant_reference=eq.${encodeURIComponent(reference)}&limit=1`);
      trackingId = rows?.[0]?.pesapal_order_tracking_id || "";
    } else if (reference.startsWith("TIDORI-BURSARY-")) {
      const rows = await supabaseRequest(env, `bursary_applications?select=pesapal_order_tracking_id&merchant_reference=eq.${encodeURIComponent(reference)}&limit=1`);
      trackingId = rows?.[0]?.pesapal_order_tracking_id || "";
    } else {
      const rows = await supabaseRequest(env, `donation_pledges?select=pesapal_order_tracking_id&merchant_reference=eq.${encodeURIComponent(reference)}&limit=1`);
      trackingId = rows?.[0]?.pesapal_order_tracking_id || "";
    }
    if (!trackingId) return json({ error: "No Pesapal tracking ID is saved for this payment. It cannot yet be reconciled automatically." }, 404);
    const result = await verifyPayment(env, trackingId, reference);
    return json({ success: true, reference, ...result });
  } catch (error) {
    console.error("Admin Pesapal reconciliation failed:", reference, error);
    return json({ error: error.message || "Pesapal could not verify this payment." }, 502);
  }
}

async function paymentStatus(request, env) {
  const reference = clean(new URL(request.url).searchParams.get("reference"), 120);
  let table, filter, select, statusField, trackingField, notFound;
  if (reference.startsWith("TIDORI-APPT-")) {
    table = "appointments"; filter = "pesapal_merchant_reference"; statusField = "payment_status";
    trackingField = "pesapal_order_tracking_id"; select = "payment_status,currency,fee_amount,paid_at,pesapal_order_tracking_id"; notFound = "Appointment payment not found.";
  } else if (reference.startsWith("TIDORI-BURSARY-")) {
    table = "bursary_applications"; filter = "merchant_reference"; statusField = "payment_status";
    trackingField = "pesapal_order_tracking_id"; select = "payment_status,currency,application_fee,paid_at,pesapal_order_tracking_id"; notFound = "Bursary payment not found.";
  } else if (/^TIDORI-[0-9a-f-]{36}$/i.test(reference)) {
    table = "donation_pledges"; filter = "merchant_reference"; statusField = "status";
    trackingField = "pesapal_order_tracking_id"; select = "status,currency,amount,pesapal_amount,exchange_rate_used,paid_at,pesapal_order_tracking_id"; notFound = "Donation not found.";
  } else return json({ error: "Invalid reference." }, 400);

  const rows = await supabaseRequest(env,
    `${table}?select=${select}&${filter}=eq.${encodeURIComponent(reference)}&limit=1`
  );
  if (!rows?.length) return json({ error: notFound }, 404);
  const record = rows[0];
  const currentStatus = record[statusField];
  if (currentStatus !== "paid" && record[trackingField]) {
    try {
      const verified = await verifyPayment(env, record[trackingField], reference);
      const refreshed = await supabaseRequest(env,
        `${table}?select=${select.replace("," + trackingField, "")}&${filter}=eq.${encodeURIComponent(reference)}&limit=1`
      );
      return json({
        ...(refreshed?.[0] || record),
        status: refreshed?.[0]?.[statusField] || verified.paymentStatus,
        verification: verified.paymentStatus,
        pesapalStatus: verified.pesapalStatus || verified.paymentStatus,
        requiresReview: Boolean(verified.requiresReview),
        amountMatches: verified.amountMatches !== false,
        currencyConverted: Boolean(verified.currencyConverted),
        pesapalAmount: verified.amount ?? null,
        pesapalCurrency: verified.currency ?? null,
      });
    } catch (error) {
      console.error("Payment status refresh failed:", reference, error);
      return json({ status: currentStatus, ...record, verification: "pending" });
    }
  }
  return json({ status: currentStatus, ...record });
}


/**
 * Two-person WebRTC signalling relay. Media travels peer-to-peer; this Durable
 * Object relays only SDP/ICE signalling and never records audio or video.
 * The unguessable room code is a bearer invitation and is checked against the
 * confirmed appointment before a socket is routed here.
 */
export class VideoRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async roomRecord(roomCode) {
    const rows = await supabaseRequest(this.env, `video_call_rooms?select=id,room_code,status&room_code=eq.${encodeURIComponent(roomCode)}&limit=1`);
    return rows?.[0] || null;
  }

  async updateParticipant(roomCode, role, status) {
    try {
      const room = await this.roomRecord(roomCode);
      if (!room) return;
      const now = new Date().toISOString();
      await supabaseRequest(this.env, `video_call_participants?room_id=eq.${room.id}&participant_role=eq.${role}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({
          status,
          ...(status === "joined" ? { joined_at: now, left_at: null } : { left_at: now }),
        }),
      });
    } catch (error) { console.error("Could not update video participant status:", error); }
  }

  async logEvent(roomCode, eventType, actorRole = "system", details = {}) {
    try {
      const room = await this.roomRecord(roomCode);
      if (!room) return;
      const sessionId = await this.ctx.storage.get("sessionId");
      await supabaseRequest(this.env, "video_call_events", {
        method: "POST",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify([{ room_id: room.id, session_id: sessionId || null, event_type: eventType, actor_role: actorRole, details }]),
      });
    } catch (error) { console.error("Video meeting history event failed:", error); }
  }

  async startSession(roomCode) {
    if (await this.ctx.storage.get("sessionId")) return;
    const room = await this.roomRecord(roomCode);
    if (!room) return;
    const rows = await supabaseRequest(this.env, "video_call_sessions", {
      method: "POST",
      headers: { prefer: "return=representation" },
      body: JSON.stringify([{ room_id: room.id }]),
    });
    const sessionId = rows?.[0]?.id;
    if (sessionId) await this.ctx.storage.put("sessionId", sessionId);
    await supabaseRequest(this.env, `video_call_participants?room_id=eq.${room.id}`, {
      method: "PATCH", headers: { prefer: "return=minimal" },
      body: JSON.stringify({ status: "joined", joined_at: new Date().toISOString(), left_at: null }),
    }).catch(error => console.error("Could not mark video participants joined:", error));
    await supabaseRequest(this.env, `video_call_rooms?id=eq.${room.id}`, {
      method: "PATCH", headers: { prefer: "return=minimal" },
      body: JSON.stringify({ status: "live", started_at: new Date().toISOString(), ended_at: null, ended_reason: null }),
    });
    await this.logEvent(roomCode, "call_started", "system");
  }

  async endSession(roomCode, reason = "host_ended") {
    const room = await this.roomRecord(roomCode);
    const sessionId = await this.ctx.storage.get("sessionId");
    if (!sessionId && room?.status === "ended") return;
    const now = new Date().toISOString();
    if (sessionId) {
      await supabaseRequest(this.env, `video_call_sessions?id=eq.${sessionId}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ ended_at: now, ended_reason: reason }),
      }).catch(error => console.error("Could not close video session:", error));
    }
    if (room) {
      await supabaseRequest(this.env, `video_call_rooms?id=eq.${room.id}`, {
        method: "PATCH", headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "ended", ended_at: now, ended_reason: reason }),
      }).catch(error => console.error("Could not close video room:", error));
    }
    await this.logEvent(roomCode, "call_ended", "system", { reason });
    await this.ctx.storage.delete("sessionId");
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required.", { status: 426 });
    }
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const roomCode = url.pathname.match(/\/api\/video\/rooms\/([0-9a-f-]{36})\/signal/i)?.[1];
    if (!["host", "guest"].includes(role) || !roomCode) return new Response("Invalid meeting role.", { status: 403 });
    const peers = this.ctx.getWebSockets();
    const sameRole = peers.some(peer => peer.deserializeAttachment()?.role === role);
    if (peers.length >= 2 || sameRole) return new Response("This meeting role is already connected or the room is full.", { status: 409 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role, roomCode, admitted: role === "host" });
    server.send(JSON.stringify({ type: "room-state", role, admitted: role === "host", peerCount: peers.length + 1 }));
    if (role === "host") {
      await this.logEvent(roomCode, "host_joined", "host");
      for (const peer of peers) {
        if (peer.deserializeAttachment()?.role === "guest") {
          try { peer.send(JSON.stringify({ type: "waiting-for-host" })); } catch {}
          server.send(JSON.stringify({ type: "guest-waiting" }));
        }
      }
    } else {
      await this.logEvent(roomCode, "guest_waiting", "guest");
      const host = peers.find(peer => peer.deserializeAttachment()?.role === "host");
      if (host) {
        try { host.send(JSON.stringify({ type: "guest-waiting" })); } catch {}
      }
      server.send(JSON.stringify({ type: "waiting-for-host" }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    if (typeof message !== "string" || message.length > 65536) return;
    let packet;
    try { packet = JSON.parse(message); } catch { return; }
    const attachment = socket.deserializeAttachment() || {};
    const { role, roomCode } = attachment;
    if (packet?.type === "admit-guest" && role === "host") {
      const guest = this.ctx.getWebSockets().find(peer => peer.deserializeAttachment()?.role === "guest");
      if (!guest) return;
      const guestAttachment = guest.deserializeAttachment() || {};
      guestAttachment.admitted = true;
      guest.serializeAttachment(guestAttachment);
      await this.startSession(roomCode);
      await this.logEvent(roomCode, "guest_admitted", "host");
      try { guest.send(JSON.stringify({ type: "admitted" })); } catch {}
      return;
    }
    if (packet?.type === "remove-guest" && role === "host") {
      const guest = this.ctx.getWebSockets().find(peer => peer.deserializeAttachment()?.role === "guest");
      if (guest) {
        try { guest.send(JSON.stringify({ type: "guest-removed" })); guest.close(4001, "Removed by host"); } catch {}
      }
      const room = await this.roomRecord(roomCode);
      if (room) {
        await supabaseRequest(this.env, `video_call_rooms?id=eq.${room.id}`, {
          method: "PATCH", headers: { prefer: "return=minimal" },
          body: JSON.stringify({ guest_token_hash: null }),
        }).catch(error => console.error("Could not revoke removed visitor link:", error));
      }
      await this.updateParticipant(roomCode, "guest", "removed");
      await this.logEvent(roomCode, "guest_removed", "host");
      return;
    }
    if (packet?.type === "end-room" && role === "host") {
      for (const peer of this.ctx.getWebSockets()) {
        try { peer.send(JSON.stringify({ type: "room-ended" })); peer.close(4002, "Meeting ended by host"); } catch {}
      }
      await this.endSession(roomCode, "host_ended");
      return;
    }
    if (packet?.type === "hangup") {
      try { socket.close(1000, "Participant left"); } catch {}
      return;
    }
    if (packet?.type === "screen-share-started" || packet?.type === "screen-share-stopped") {
      await this.logEvent(roomCode, packet.type === "screen-share-started" ? "screen_share_started" : "screen_share_stopped", role);
      return;
    }
    if (!["offer", "answer", "ice"].includes(packet?.type)) return;
    const peers = this.ctx.getWebSockets();
    const other = peers.find(peer => peer !== socket);
    if (!other) return;
    const otherAttachment = other.deserializeAttachment() || {};
    const permitted = role === "host"
      ? otherAttachment.role === "guest" && otherAttachment.admitted
      : role === "guest" && attachment.admitted && otherAttachment.role === "host";
    if (!permitted) return;
    const safe = JSON.stringify({
      type: packet.type,
      ...(packet.type === "offer" || packet.type === "answer" ? { description: packet.description } : {}),
      ...(packet.type === "ice" ? { candidate: packet.candidate } : {}),
    });
    try { other.send(safe); } catch {}
  }

  async webSocketClose(socket) {
    const attachment = socket.deserializeAttachment() || {};
    const remaining = this.ctx.getWebSockets();
    for (const peer of remaining) {
      try {
        if (attachment.role === "guest") peer.send(JSON.stringify({ type: "peer-left" }));
        else peer.send(JSON.stringify({ type: "room-ended" }));
      } catch {}
    }
    if (attachment.role === "guest") {
      await this.updateParticipant(attachment.roomCode, "guest", "left");
      await this.logEvent(attachment.roomCode, "participant_left", "guest");
    }
    if (attachment.role === "host") await this.updateParticipant(attachment.roomCode, "host", "left");
    if (attachment.role === "host") {
      for (const peer of remaining) { try { peer.close(4002, "Host disconnected"); } catch {} }
      await this.endSession(attachment.roomCode, "host_disconnected");
    } else if (remaining.length === 0) {
      await this.endSession(attachment.roomCode, "participants_left");
    }
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }
}

async function cloudflareTurnIceServers(env) {
  const keyId = String(env.CLOUDFLARE_TURN_KEY_ID || "").trim();
  const keyToken = String(env.CLOUDFLARE_TURN_KEY_TOKEN || "").trim();
  if (!keyId || !keyToken) return null;

  if (!/^[a-f0-9]{32}$/i.test(keyId) || !/^[a-f0-9]{64}$/i.test(keyToken)) {
    throw new Error("Cloudflare TURN key configuration is invalid. Check the TURN key ID and token secrets.");
  }

  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${keyToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ ttl: 86400 }),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.iceServers) || payload.iceServers.length === 0) {
    console.error("Cloudflare TURN credential generation failed:", response.status, payload.errors || payload);
    throw new Error("Cloudflare could not generate temporary TURN credentials. Check the TURN key ID and secret in Worker settings.");
  }
  return payload.iceServers;
}

const SEO_ORIGIN = "https://www.tidoriministries.org";
const SEO_STATIC_PATHS = ["/", "/about", "/outreach", "/events", "/blog", "/ministries", "/team", "/give", "/bursaries", "/volunteer", "/contact", "/appointments", "/spiritual-mentoring"];

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/[<>&"]/g, char => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[char]))
    .replace(/'/g, "&apos;");
}

async function publicSitemap(env) {
  let urls = SEO_STATIC_PATHS.map(path => `<url><loc>${SEO_ORIGIN}${path}</loc></url>`);
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const settings = await supabaseRequest(env, "site_content?select=content&id=eq.main&limit=1");
      const seoSettings = settings?.[0]?.content?.seo || {};
      const allowIndexing = seoSettings.allowIndexing !== false;
      if (!allowIndexing) urls = [];
      else {
        const pageSettings = seoSettings.pages || {};
        urls = SEO_STATIC_PATHS.filter(path => pageSettings[path]?.noindex !== true)
          .map(path => `<url><loc>${SEO_ORIGIN}${path}</loc></url>`);
        const posts = await supabaseRequest(env, "posts?select=slug,published_at,seo_noindex&published=eq.true&order=published_at.desc&limit=5000");
        for (const post of posts || []) {
          if (!post.slug || post.seo_noindex === true) continue;
          const loc = `${SEO_ORIGIN}/blog/${encodeURIComponent(post.slug)}`;
          const lastmod = post.published_at ? `<lastmod>${xmlEscape(new Date(post.published_at).toISOString())}</lastmod>` : "";
          urls.push(`<url><loc>${xmlEscape(loc)}</loc>${lastmod}</url>`);
        }
      }
    } catch (error) { console.error("Tidori sitemap could not load CMS SEO settings or published posts:", error); }
  }
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`, {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=900, s-maxage=900" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/sitemap.xml" && request.method === "GET") return await publicSitemap(env);
      const videoIceMatch = url.pathname.match(/^\/api\/video\/rooms\/([0-9a-f-]{36})\/ice$/i);
      if (videoIceMatch && request.method === "GET") {
        if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Video calling is not configured." }, 503);
        const roomCode = videoIceMatch[1];
        const accessKey = url.searchParams.get("key") || "";
        if (!/^[0-9a-f]{64}$/i.test(accessKey)) return json({ error: "Invalid meeting invitation." }, 401);
        const rooms = await supabaseRequest(env,
          `video_call_rooms?select=id,status,host_token_hash,guest_token_hash,is_test,owner_user_id,call_mode,appointment:appointments(status,meeting_mode)&room_code=eq.${encodeURIComponent(roomCode)}&limit=1`
        );
        const room = rooms?.[0];
        const approvedAppointment = room?.appointment?.status === "confirmed" && ["video", "audio"].includes(room?.appointment?.meeting_mode);
        const validTestRoom = room?.is_test === true && Boolean(room?.owner_user_id);
        if (!room || !["scheduled", "live"].includes(room.status) || (!approvedAppointment && !validTestRoom)) {
          return json({ error: "This meeting link is invalid, expired or not yet approved." }, 404);
        }
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessKey));
        const keyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        if (keyHash !== room.host_token_hash && keyHash !== room.guest_token_hash) return json({ error: "This invitation has expired." }, 403);
        const cloudflareIceServers = await cloudflareTurnIceServers(env);
        const iceServers = cloudflareIceServers || [{ urls: ["stun:stun.cloudflare.com:3478"] }];
        const turnConfigured = Boolean(cloudflareIceServers?.some(server =>
          (Array.isArray(server.urls) ? server.urls : [server.urls]).some(value => String(value).startsWith("turn"))
        ));
        return json({ iceServers, turnConfigured, meetingMode: room?.call_mode || room?.appointment?.meeting_mode || "video" });
      }
      const videoSignalMatch = url.pathname.match(/^\/api\/video\/rooms\/([0-9a-f-]{36})\/signal$/i);
      if (videoSignalMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        if (!env.VIDEO_ROOMS || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: "Video calling is not configured on this Worker yet." }, 503);
        }
        const roomCode = videoSignalMatch[1];
        const accessKey = url.searchParams.get("key") || "";
        if (!/^[0-9a-f]{64}$/i.test(accessKey)) return json({ error: "Invalid meeting invitation." }, 401);
        const rooms = await supabaseRequest(env,
          `video_call_rooms?select=id,status,host_token_hash,guest_token_hash,is_test,owner_user_id,call_mode,appointment:appointments(status,meeting_mode)&room_code=eq.${encodeURIComponent(roomCode)}&limit=1`
        );
        const room = rooms?.[0];
        const approvedAppointment = room?.appointment?.status === "confirmed" && ["video", "audio"].includes(room?.appointment?.meeting_mode);
        const validTestRoom = room?.is_test === true && Boolean(room?.owner_user_id);
        if (!room || !["scheduled", "live"].includes(room.status) || (!approvedAppointment && !validTestRoom)) {
          return json({ error: "This meeting link is invalid, expired or not yet approved." }, 404);
        }
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessKey));
        const keyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        const role = keyHash === room.host_token_hash ? "host" : keyHash === room.guest_token_hash ? "guest" : null;
        if (!role) return json({ error: "This invitation has expired or is not valid." }, 403);
        url.searchParams.set("role", role);
        url.searchParams.set("roomId", room.id);
        const id = env.VIDEO_ROOMS.idFromName(roomCode);
        return env.VIDEO_ROOMS.get(id).fetch(new Request(url.toString(), request));
      }
      if (url.pathname === "/api/push/register" && ["POST", "DELETE"].includes(request.method)) {
        return await pushDevice(request, env);
      }
      if (url.pathname === "/api/notifications/database-event" && request.method === "POST") {
        return await databasePushEvent(request, env);
      }
      if (url.pathname === "/api/webhooks/smsug" && ["GET", "POST"].includes(request.method)) {
        return await smsugDeliveryWebhook(request, env);
      }
      if (url.pathname === "/api/auth/sms-mfa/status" && request.method === "GET") return await tidoriSmsMfaStatus(request, env);
      if (url.pathname === "/api/auth/sms-mfa/challenge" && request.method === "POST") return await tidoriSmsMfaChallenge(request, env);
      if (url.pathname === "/api/auth/sms-mfa/verify" && request.method === "POST") return await tidoriSmsMfaVerify(request, env);
      if (url.pathname === "/api/auth/hooks/send-sms" && request.method === "POST") {
        return await supabaseSendSmsHook(request, env);
      }
      if (url.pathname === "/api/admin/sms" && ["GET", "POST"].includes(request.method)) {
        return await adminSmsApi(request, env);
      }
      if (url.pathname === "/api/verification/challenge" && request.method === "POST") return await verificationApi(request, env, "challenge");
      if (url.pathname === "/api/verification/verify" && request.method === "POST") return await verificationApi(request, env, "verify");
      if (url.pathname === "/api/admin/director-notifications" && ["GET", "POST", "PATCH"].includes(request.method)) return await directorNotificationsApi(request, env);
      if (url.pathname === "/api/admin/financial-event" && request.method === "POST") return await manualFinancialEventApi(request, env);
      if (url.pathname === "/api/invitations/accept" && request.method === "POST") return await markInvitationAcceptedApi(request, env);
      if (url.pathname === "/api/admin/sms-settings" && ["GET", "PATCH"].includes(request.method)) {
        return await adminSmsSettings(request, env);
      }
      if (url.pathname === "/api/admin/users" && ["GET", "POST", "PATCH"].includes(request.method)) {
        return await adminUsers(request, env);
      }
      if (url.pathname === "/api/admin/pesapal/ipn" && ["GET", "POST"].includes(request.method)) {
        return await adminPesapalIpn(request, env);
      }
      if (url.pathname === "/api/appointments/fees" && request.method === "GET") {
        return await appointmentFees(request, env);
      }
      if (url.pathname === "/api/appointments/request" && request.method === "POST") {
        return await createAppointmentRequest(request, env);
      }
      if (url.pathname === "/api/bursary/payment" && request.method === "POST") return await createBursaryPayment(request, env);
      if (url.pathname === "/api/bursary/applications" && ["GET", "POST"].includes(request.method)) return await bursaryApplicantApi(request, env);
      if (url.pathname === "/api/payments/exchange-rate" && request.method === "GET") return await publicGivingExchangeRate(env);
      if (url.pathname === "/api/payments/pesapal/create" && request.method === "POST") {
        return await createPayment(request, env);
      }
      if (url.pathname === "/api/payments/pesapal/ipn" && ["GET", "POST"].includes(request.method)) {
        return await handleNotification(request, env, false);
      }
      if (url.pathname === "/api/payments/pesapal/callback" && request.method === "GET") {
        return await handleNotification(request, env, true);
      }
      if (url.pathname === "/api/admin/payments/reconcile" && request.method === "POST") {
        return await reconcilePesapalPayment(request, env);
      }
      if (url.pathname === "/api/admin/finance/bursaries" && request.method === "GET") {
        return await adminFinanceBursaries(request, env);
      }
      if (url.pathname === "/api/payments/status" && request.method === "GET") {
        return await paymentStatus(request, env);
      }
      if (url.pathname.startsWith("/api/")) return json({ error: "Not found." }, 404);

      // Cloudflare's [assets] not_found_handling = "single-page-application"
      // serves index.html for React Router paths (including /admin).
      // Let the asset binding handle that fallback; avoid constructing a
      // second document request which can cause redirect loops.
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error("Tidori Worker request failed:", error);
      return json({ error: "The request could not be completed. Please try again." }, 500);
    }
  },
};
