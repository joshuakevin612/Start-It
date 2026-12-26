/** One-line, plain explanations for words the owner may meet. Shown by the Term component. */
export const GLOSSARY = {
  vercel: "A company that puts websites on the internet. StartIt uses your own Vercel account for yours.",
  token: "A long password that lets StartIt use another service for you.",
  lead: "Someone who left their email on your website, or someone you added yourself.",
  landing: "One page that explains your idea and lets interested people leave their email.",
  brief: "Your idea on one page: the problem, who has it, and your plan. Everything else is made from it.",
  liftoff: "How strong your idea looks, from 0 to 100. It is the AI’s opinion, not a measurement.",
  moodboard: "Reads the colors and fonts of websites you like, so yours can look similar.",
  tray: "The small icons near the clock on your taskbar.",
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;
