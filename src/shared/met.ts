// How hard common activities are, in METs (multiples of resting energy use), rounded from the
// Compendium of Physical Activities. Calories burned ≈ MET × body weight (kg) × hours.
// The agent picks the closest activity (or gives its own MET); this table is the fallback.

export interface MetActivity {
  name: string;
  met: number;
  /** Words that point to it; the activity whose words match best wins. */
  words: string[];
}

export const MET_ACTIVITIES: readonly MetActivity[] = [
  { name: "Walking, slow (2 mph)", met: 2.8, words: ["walk", "stroll", "slow"] },
  { name: "Walking, moderate (3 mph)", met: 3.5, words: ["walk", "walking"] },
  { name: "Walking, brisk (3.5 mph)", met: 4.3, words: ["walk", "brisk", "power"] },
  { name: "Walking the dog", met: 3.0, words: ["dog", "walk"] },
  { name: "Hiking", met: 6.0, words: ["hike", "hiking", "trail"] },
  { name: "Hiking with a heavy pack", met: 7.8, words: ["hike", "backpacking", "pack", "rucking", "ruck"] },
  { name: "Jogging", met: 7.0, words: ["jog", "jogging"] },
  { name: "Running (6 mph)", met: 9.8, words: ["run", "running"] },
  { name: "Running, fast (8 mph)", met: 11.8, words: ["run", "running", "fast", "tempo", "intervals", "sprint"] },
  { name: "Treadmill, walking incline", met: 6.0, words: ["treadmill", "incline"] },
  { name: "Cycling, leisurely (<10 mph)", met: 4.0, words: ["bike", "cycling", "ride", "easy", "leisurely", "casual"] },
  { name: "Cycling, moderate (12–14 mph)", met: 8.0, words: ["bike", "biking", "cycling", "ride", "road"] },
  { name: "Cycling, hilly or fast (14–16 mph)", met: 10.0, words: ["bike", "cycling", "ride", "hilly", "hills", "fast", "climbing"] },
  { name: "Mountain biking", met: 8.5, words: ["mountain", "mtb", "bike", "trail"] },
  { name: "Stationary bike, moderate", met: 6.8, words: ["stationary", "peloton", "indoor", "bike", "trainer"] },
  { name: "Spin class", met: 8.5, words: ["spin", "spinning"] },
  { name: "Swimming, leisurely", met: 6.0, words: ["swim", "swimming", "pool"] },
  { name: "Swimming laps, vigorous", met: 9.8, words: ["swim", "laps", "freestyle"] },
  { name: "Elliptical", met: 5.0, words: ["elliptical"] },
  { name: "Rowing machine", met: 7.0, words: ["row", "rowing", "erg", "rower"] },
  { name: "Stair climber", met: 9.0, words: ["stair", "stairmaster", "stepmill", "climber"] },
  { name: "Climbing stairs", met: 4.0, words: ["stairs"] },
  { name: "Weight lifting", met: 3.5, words: ["weights", "lifting", "lift", "strength", "gym", "resistance"] },
  { name: "Weight lifting, vigorous", met: 6.0, words: ["weights", "lifting", "powerlifting", "heavy", "deadlift", "squat"] },
  { name: "Circuit training / HIIT", met: 8.0, words: ["circuit", "hiit", "crossfit", "bootcamp", "interval"] },
  { name: "Calisthenics", met: 3.8, words: ["calisthenics", "pushups", "situps", "bodyweight"] },
  { name: "Yoga", met: 2.5, words: ["yoga", "hatha"] },
  { name: "Power yoga", met: 4.0, words: ["yoga", "power", "vinyasa", "hot"] },
  { name: "Pilates", met: 3.0, words: ["pilates"] },
  { name: "Stretching", met: 2.3, words: ["stretch", "stretching", "mobility"] },
  { name: "Aerobics class", met: 7.3, words: ["aerobics", "zumba", "step"] },
  { name: "Dancing", met: 5.0, words: ["dance", "dancing"] },
  { name: "Jumping rope", met: 11.8, words: ["jump", "rope", "skipping"] },
  { name: "Tennis, singles", met: 8.0, words: ["tennis", "singles"] },
  { name: "Tennis, doubles", met: 6.0, words: ["tennis", "doubles"] },
  { name: "Pickleball", met: 4.5, words: ["pickleball"] },
  { name: "Badminton", met: 5.5, words: ["badminton"] },
  { name: "Basketball game", met: 8.0, words: ["basketball", "hoops"] },
  { name: "Soccer", met: 7.0, words: ["soccer", "football", "futsal"] },
  { name: "Volleyball", met: 4.0, words: ["volleyball"] },
  { name: "Softball / baseball", met: 5.0, words: ["softball", "baseball"] },
  { name: "Golf, walking", met: 4.8, words: ["golf", "walking"] },
  { name: "Golf, with a cart", met: 3.5, words: ["golf", "cart"] },
  { name: "Martial arts", met: 5.3, words: ["martial", "karate", "judo", "taekwondo", "jiujitsu", "bjj"] },
  { name: "Boxing, bag", met: 5.5, words: ["boxing", "kickboxing", "bag"] },
  { name: "Rock climbing", met: 7.5, words: ["climbing", "bouldering", "rock"] },
  { name: "Kayaking", met: 5.0, words: ["kayak", "kayaking", "canoe", "paddling"] },
  { name: "Paddleboarding", met: 6.0, words: ["paddleboard", "sup", "paddleboarding"] },
  { name: "Surfing", met: 3.0, words: ["surf", "surfing"] },
  { name: "Skiing, downhill", met: 5.3, words: ["ski", "skiing", "downhill", "snowboard", "snowboarding"] },
  { name: "Cross-country skiing", met: 9.0, words: ["cross", "country", "nordic", "xc", "ski"] },
  { name: "Snowshoeing", met: 5.3, words: ["snowshoe", "snowshoeing"] },
  { name: "Ice skating", met: 7.0, words: ["skating", "ice"] },
  { name: "Inline skating", met: 7.5, words: ["rollerblading", "inline", "skating"] },
  { name: "Horseback riding", met: 5.5, words: ["horse", "horseback", "riding"] },
  { name: "Gardening", met: 3.8, words: ["garden", "gardening", "weeding", "planting"] },
  { name: "Yard work", met: 4.0, words: ["yard", "raking", "leaves", "shoveling"] },
  { name: "Mowing, push mower", met: 5.5, words: ["mow", "mowing", "lawn"] },
  { name: "Housework", met: 3.3, words: ["cleaning", "housework", "vacuuming", "chores"] },
];

/** The table's best match for an activity's description, or undefined when nothing fits. */
export function metFor(description: string): MetActivity | undefined {
  const words = description.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  let best: MetActivity | undefined;
  let bestScore = 0;
  for (const a of MET_ACTIVITIES) {
    // Each matching word counts; a word only in the description's head counts a little more.
    const score = a.words.reduce((s, w) => s + (words.some((x) => x === w || (x.length > 3 && x.startsWith(w))) ? 1 : 0), 0) / (1 + a.words.length * 0.05);
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

/** kcal for `minutes` at `met` for someone weighing `kg`. */
export function metKcal(met: number, kg: number, minutes: number): number {
  return Math.round(met * kg * (minutes / 60));
}
