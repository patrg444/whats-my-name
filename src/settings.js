// Everything that can be set. This is the only place that knows how many earlier votes a percentage needs.
export function readSettings(env = {}) {
  const pick = (name, ...choices) => {
    const value = env[name] || choices[0];                 // the first choice is the default
    if (!choices.includes(value)) throw new Error(`${name} has to be ${choices.join(' or ')}.`);
    return value;
  };
  const minVotes = env.MIN_VOTES || '20';
  if (!/^[1-9]\d{0,5}$/.test(minVotes)) throw new Error('MIN_VOTES has to be a whole number, 1 or more.');
  return {
    minVotes: Number(minVotes),
    groupAccents: pick('GROUP_ACCENTS', 'yes', 'no') === 'yes',    // yes: with or without its accents, a name is one name in the tally
    guessesBy: pick('GUESSES_BY', 'player', 'owner', 'ai', 'test'), // only a player's guess is a vote
    people: pick('PEOPLE', 'made-up', 'live', 'none')
  };
}
