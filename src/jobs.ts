import { abilities } from './abilities.ts';
import { loadJobs } from './content-pack.ts';

export type Job = {
  no: number; name: string; requires: Record<string, number>; bmiMin: number | null; bmiMax: number | null;
  wage: number; payEvery: number; sex: '' | 'm' | 'f'; heightMin: number | null;
  bodyCost: number; mindCost: number; rank: number; masteredJob: string; bonus: number; raise: number;
};
export type Applicant = { abilities: string; height_cm: number; weight_kg: number; sex: string; mastered_no: number | null };

let directory: Map<number, Job> | undefined;
export const jobs = () => directory ??= new Map(loadJobs().map(job => [job.no, job]));
export const findJob = (no: number | null) => no === null ? undefined : jobs().get(no);

// The source rounds the weight to one decimal and keeps the whole number of the index.
export const bmi = (height: number, weight: number) => Math.trunc(Number(weight.toFixed(1)) / (height / 100) / (height / 100));

// Each unmet condition, named by ability id, `bmi`, `height`, `sex` or `mastered`.
export function unmet(job: Job, person: Applicant): string[] {
  const values: number[] = JSON.parse(person.abilities);
  const index = bmi(person.height_cm, person.weight_kg);
  const failed = abilities.filter(({ id }, i) => values[i] < (job.requires[id] ?? 0)).map(({ id }) => id);
  if (index < (job.bmiMin ?? 0) || (job.bmiMax && index > job.bmiMax)) failed.push('bmi');
  if (person.height_cm < (job.heightMin ?? 0)) failed.push('height');
  if (job.sex && job.sex !== person.sex) failed.push('sex');
  if (job.masteredJob && findJob(person.mastered_no)?.name !== job.masteredJob) failed.push('mastered');
  return failed;
}

// Every 100 points of experience is a level, and each level raises the wage.
export const wageAt = (job: Job, experience: number) =>
  job.wage + job.wage * Math.trunc(experience / 100) / 100 * job.raise;
