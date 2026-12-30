// Only aggregated statistics leave this script. Keep listening notes and raw ballots local.
import { readFileSync, statSync } from 'node:fs'
import { ballot, summarizeBallots } from '../src/preference.ts'
const files = process.argv.slice(2)
const ratings = files.flatMap((file) => {
  if (statSync(file).size > 2_000_000) throw Error('Ballot file exceeds 2 MB')
  return ballot.parse(JSON.parse(readFileSync(file, 'utf8'))).votes
})
console.log(JSON.stringify(summarizeBallots(ratings), null, 2))
