// Sends the sign-in code. Uses EmailJS's REST API (server side).
// Enable "Allow EmailJS API for non-browser applications" in your EmailJS account settings.
// Template variables used: {{to_email}} and {{otp}}.

export const emailConfigured = () =>
  Boolean(process.env.EMAILJS_SERVICE_ID && process.env.EMAILJS_TEMPLATE_ID && process.env.EMAILJS_PUBLIC_KEY && process.env.EMAILJS_PRIVATE_KEY);

export async function sendOtpEmail(to, otp) {
  const r = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      service_id: process.env.EMAILJS_SERVICE_ID,
      template_id: process.env.EMAILJS_TEMPLATE_ID,
      user_id: process.env.EMAILJS_PUBLIC_KEY,
      accessToken: process.env.EMAILJS_PRIVATE_KEY,
      template_params: { to_email: to, otp },
    }),
  });
  if (!r.ok) throw new Error("EmailJS responded " + r.status + ": " + (await r.text()).slice(0, 200));
}
