/** Rotating diet tips (30) and motivational quotes (30). */

const DIET_TIPS = [
  "🥗 Start breakfast with protein (eggs, dal, paneer, or curd) so you stay full longer.",
  "🥗 Add one colourful vegetable to lunch and dinner today.",
  "🥗 Swap deep-fried snacks for roasted chana or a handful of nuts.",
  "🥗 Drink water before meals—not instead of food when you are hungry.",
  "🥗 Use smaller plates; same food feels more satisfying.",
  "🥗 Include fibre: whole grains, salad, or sprouts with one meal.",
  "🥗 Limit sugary drinks today; choose water, buttermilk, or plain tea.",
  "🥗 Eat slowly—put the spoon down between bites for one meal.",
  "🥗 Plan tonight's dinner protein so you are not stuck with only carbs.",
  "🥗 Add cucumber or tomato to every meal for crunch without extra oil.",
  "🥗 If you crave sweets, pair a small portion with nuts, not alone.",
  "🥗 Cook with less oil today; try steaming, grilling, or air-frying.",
  "🥗 Do not skip lunch—it often leads to overeating at night.",
  "🥗 Keep fruit visible on the table for easy healthy snacks.",
  "🥗 Half your plate vegetables at dinner when possible.",
  "🥗 Choose whole fruit over juice for more fibre.",
  "🥗 Add curd or raita to balance spicy meals.",
  "🥗 Limit restaurant food to one meal today if you can.",
  "🥗 Read labels: hidden sugar often hides in sauces and cereals.",
  "🥗 Batch-cook one healthy item (dal, soup) for busy days.",
  "🥗 Eat at the table, not in front of a screen, for one meal.",
  "🥗 Hydrate before coffee or chai in the morning.",
  "🥗 Add lentils or beans to stretch protein without heaviness.",
  "🥗 If eating out, order salad or sabzi first.",
  "🥗 Midnight hunger? Warm water or light fruit, not heavy snacks.",
  "🥗 Use herbs and lemon for flavour instead of extra salt.",
  "🥗 Keep healthy snacks in your bag when you leave home.",
  "🥗 Balance rice/roti with protein and vegetables on the same plate.",
  "🥗 Thank your body for fueling your walk today—eat with kindness.",
  "🥗 One small upgrade beats a perfect diet you cannot sustain.",
];

const QUOTES = [
  "Day 1 is done. You showed up, and that matters.",
  "Small steps compound. Trust the process.",
  "Discipline is choosing what you want most over what you want now.",
  "You are building a version of yourself that future you will thank.",
  "Consistency beats intensity on the days that feel ordinary.",
  "Rest is part of progress, not the opposite of it.",
  "Your streak is a story—write today's page with honesty.",
  "Water, walk, breath—simple tools, real power.",
  "You do not need a perfect day. You need a real effort.",
  "Morning courage sets the tone; honour it tonight.",
  "Every YES is a vote for the life you want.",
  "Hard days count too when you keep showing up.",
  "Progress is quiet until one day it is obvious.",
  "Treat your body like a partner, not a project to punish.",
  "One glass of water, one step, one breath—start there.",
  "You have done harder things than waking up on time.",
  "Let today's walk clear your mind, not only your body.",
  "Gentle with yourself, serious about the habit.",
  "Ninety days is long; today is the only day you control.",
  "Sleep is training recovery—protect your 10 pm boundary.",
  "Breath work is strength for your nervous system.",
  "Compare you to yesterday, not to anyone else's highlight.",
  "A missed task is data, not a verdict on your worth.",
  "Celebrate effort; results follow reliable habits.",
  "Your family sees your commitment—keep leading by example.",
  "Rain or shine, you chose movement—that is identity.",
  "Prayer and pause: anchor the day you rushed through.",
  "Thirty days in—you are not the person who started.",
  "Sixty days: habits are becoming home.",
  "Ninety days: not an ending—a foundation you built.",
];

function dietTipForDay(dayIndex) {
  if (dayIndex < 1) return DIET_TIPS[0];
  return DIET_TIPS[(dayIndex - 1) % DIET_TIPS.length];
}

function quoteForDay(dayIndex) {
  if (dayIndex < 1) return QUOTES[0];
  return QUOTES[(dayIndex - 1) % QUOTES.length];
}

const DAY1_HARD_QUOTE = "Today was hard. Tomorrow is a fresh start.";

module.exports = {
  DIET_TIPS,
  QUOTES,
  dietTipForDay,
  quoteForDay,
  DAY1_HARD_QUOTE,
};