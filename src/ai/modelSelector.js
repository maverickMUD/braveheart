// Model tiers — override any via .env
const MODELS = {
  fast: process.env.ANTHROPIC_MODEL_FAST || 'claude-haiku-4-5',   // Routine emails
  smart: process.env.ANTHROPIC_MODEL_SMART || 'claude-sonnet-4-5', // Negotiation, financing, hot leads
  best: process.env.ANTHROPIC_MODEL_BEST || 'claude-opus-4-5',     // Legal, complaints, escalations
};

// Opus: legal threats, major complaints, fraud signals — need the best reasoning available
const ESCALATION_SIGNALS = [
  'attorney', 'lawyer', 'lawsuit', 'legal action', 'sue ', 'suing', 'court',
  'better business bureau', 'bbb', 'lemon law', 'lemon vehicle',
  'fraud', 'scam', 'deceptive', 'false advertising', 'consumer protection',
  'news', 'reporter', 'media', 'social media post', 'review bomb',
];

// Sonnet: price negotiation, financing, purchase intent, trade-in — need solid reasoning, not just summarization
const NEGOTIATION_SIGNALS = [
  // Price
  'best price', 'lowest price', 'beat', 'match', 'other dealer', 'competitor',
  'what will you take', 'can you do', 'out the door', 'otd price', 'invoice',
  'msrp', 'below market', 'market adjustment', 'dealer markup', 'no markup',
  // Financing
  'financing', 'finance', ' apr ', 'interest rate', 'monthly payment',
  'down payment', 'balloon', 'lease', 'residual', 'money factor',
  // Trade-in (avoid 'trade' alone — too broad, matches "do not trade with list" etc.)
  'trade-in', 'trade in', 'my trade', 'trading in', 'my current car', 'my vehicle',
  'what will you give', 'what is my car worth', 'carmax',
  // Purchase intent
  'ready to buy', 'want to purchase', 'looking to buy', 'this week',
  'today', 'come in', 'deposit', 'hold the car', 'reserve',
  // Incentives
  'rebate', 'incentive', 'cashback', 'cash back', 'discount', 'deal',
  'promotion', 'special offer', 'employee price', 'military', 'first responder',
];

function selectModel(email) {
  const haystack = [
    email.subject ?? '',
    email.body_text ?? '',
  ].join(' ').toLowerCase();

  const escalation = ESCALATION_SIGNALS.find(s => haystack.includes(s));
  if (escalation) {
    return { model: MODELS.best, tier: 'best', trigger: escalation };
  }

  const negotiation = NEGOTIATION_SIGNALS.find(s => haystack.includes(s));
  if (negotiation) {
    return { model: MODELS.smart, tier: 'smart', trigger: negotiation };
  }

  return { model: MODELS.fast, tier: 'fast', trigger: null };
}

module.exports = { selectModel, MODELS };
