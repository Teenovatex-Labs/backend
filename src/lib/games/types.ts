export interface GameQuestion {
  id: string;
  chapter: string;
  theme: 'cream' | 'yellow' | 'rose' | 'pink';
  picture: string;
  scene: string;
  question: string;
  options: { id: string; text: string; w: number }[];
  feedback: string;
}

export interface Game {
  event: string;
  questions: GameQuestion[];
  /** Asked last and never scored. */
  promise: GameQuestion;
  strengths: { name: string; questions: string[]; line: string }[];
  encouragement: { below: number; line: string };
}
