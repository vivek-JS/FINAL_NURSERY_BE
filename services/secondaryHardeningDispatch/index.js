/**
 * Secondary hardening WhatsApp dispatch flow.
 * parser  — read load / return / D / sowing messages
 * inbound — route the chat and keep the vehicle session
 * logic   — match the vehicle and apply load, unload, return
 */
export * from "./parser.js";
export * from "./logic.js";
export {
  handleHardeningLoadInboundMessage,
  rememberSlipChoice,
} from "./inbound.js";
