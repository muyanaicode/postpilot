declare module "*price_book.seed.mjs" {
  export interface PlgPhaseSeed {
    label_zh: string;
    label_en: string;
    usd: number;
    cny: number;
    seat_cap: number;
  }

  export interface PlgPlanSeed {
    id: string;
    name_zh: string;
    name_en: string;
    max_devices: number;
    bonus_credits: number;
    schedule_enabled: boolean;
    agent_automation_enabled: boolean;
    active_phase: string;
    phases: Record<string, PlgPhaseSeed>;
  }

  export interface PostPilotPlgSeed {
    updated_at: string;
    checkout_base_url: string;
    free: {
      id: string;
      daily_deliveries: number;
      max_platforms_per_delivery: number;
      schedule_enabled: boolean;
      agent_automation_enabled: boolean;
    };
    plans: Record<string, PlgPlanSeed>;
    referral: {
      referrer_bonus_credits: number;
      invitee_bonus_credits: number;
    };
  }

  export const PRICE_BOOK_SEED: {
    postpilot_plg: PostPilotPlgSeed;
  };
}
