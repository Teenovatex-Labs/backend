import type { Game } from '../../lib/games/types.js';

// Server only. Weights and feedback give the answers away, so the API sends one question at a time without
// weights, and a feedback line only once that question has been answered.
export const iwaya: Game = {
  event: 'iwaya',
  questions: [
    {
      id: 'q1', chapter: 'Start where you are', theme: 'cream', picture: 'board',
      scene: 'Your school has no Physics teacher. The exam is four months away.',
      question: 'What do you do first?',
      options: [
        { id: 'textbook', text: 'Start the textbook tonight and watch videos on the hard parts.', w: 100 },
        { id: 'classmate', text: 'Ask a classmate who understands it to teach you on Saturdays.', w: 75 },
        { id: 'write', text: 'Write to the school and wait until they send a new teacher.', w: 20 },
        { id: 'leave', text: 'Leave Physics and put all your time into the other subjects.', w: 10 },
      ],
      feedback: 'Shazily had no Physics teacher either. He used textbooks and YouTube.',
    },
    {
      id: 'q2', chapter: 'Start where you are', theme: 'cream', picture: 'code',
      scene: 'Koded is now the Chief Technology Officer at TeenovateX Labs.',
      question: 'How old was he when his interest in coding started?',
      options: [
        { id: 'nine', text: 'Nine', w: 100 },
        { id: 'thirteen', text: 'Thirteen', w: 0 },
        { id: 'sixteen', text: 'Sixteen', w: 0 },
        { id: 'nineteen', text: 'Nineteen', w: 0 },
      ],
      feedback: "He was nine. You can start at any age, including today's.",
    },
    {
      id: 'q3', chapter: 'Start where you are', theme: 'cream', picture: 'hand',
      scene: 'You are at a programme like this one. The speaker asks a question. Your idea is only half ready.',
      question: 'What do you do?',
      options: [
        { id: 'raise', text: 'Raise your hand and share the half you already have.', w: 100 },
        { id: 'after', text: 'Walk up to the speaker afterwards and explain it.', w: 75 },
        { id: 'whisper', text: 'Whisper it to your friend and see what they think.', w: 30 },
        { id: 'keep', text: 'Keep it to yourself until you have the whole idea.', w: 0 },
      ],
      feedback: 'Shazily raised his hand with a half-ready idea. He went home with a laptop.',
    },
    {
      id: 'q4', chapter: 'The door', theme: 'yellow', picture: 'door',
      scene: 'Think about the order of our story.',
      question: 'What came before the hackathons, the internships and the prize money?',
      options: [
        { id: 'school', text: 'WAEC, JAMB and getting into school', w: 100 },
        { id: 'laptop', text: 'A new laptop and very fast internet', w: 0 },
        { id: 'uncle', text: 'A rich uncle with the right contacts', w: 0 },
        { id: 'followers', text: 'Plenty of followers on social media', w: 0 },
      ],
      feedback: 'Books opened the door. The rest was waiting inside.',
    },
    {
      id: 'q5', chapter: 'The door', theme: 'yellow', picture: 'calendar',
      scene: 'Your friend says, "JAMB? There is still plenty of time."',
      question: 'When does registration for the 2027 exam close?',
      options: [
        { id: 'jan17', text: '17 January', w: 100 },
        { id: 'jan31', text: '31 January', w: 0 },
        { id: 'feb20', text: '20 February', w: 0 },
        { id: 'mar25', text: '25 March', w: 0 },
      ],
      feedback: '17 January. The e-PIN stops selling two days earlier, on the 15th.',
    },
    {
      id: 'q6', chapter: 'The door', theme: 'yellow', picture: 'signpost',
      scene: 'You want to study Law. You also love design.',
      question: 'Which plan takes you furthest?',
      options: [
        { id: 'both', text: 'Study Law and keep building your design skill beside it.', w: 100 },
        { id: 'later', text: 'Study Law now and come back to design after you graduate.', w: 55 },
        { id: 'design', text: 'Go fully into design now and leave university for later.', w: 25 },
        { id: 'wait', text: 'Wait at home for a year until you are sure which is better.', w: 0 },
      ],
      feedback: "Pick any course. Add one skill. You don't have to drop one for the other.",
    },
    {
      id: 'q7', chapter: 'When it gets hard', theme: 'rose', picture: 'trophy',
      scene: 'Your team enters a big competition. You are out at the first stage.',
      question: 'What happens next?',
      options: [
        { id: 'again', text: 'Find out what went wrong and enter again next year.', w: 100 },
        { id: 'stronger', text: 'Look for a stronger team and join them next time.', w: 65 },
        { id: 'smaller', text: 'Try a smaller competition where you can surely win.', w: 45 },
        { id: 'accept', text: 'Accept that competitions are for a different kind of person.', w: 0 },
      ],
      feedback: 'Shazily went out at the first stage too. The next year his team came second and won ₦3 million.',
    },
    {
      id: 'q8', chapter: 'When it gets hard', theme: 'rose', picture: 'clock',
      scene: 'You have two free hours every evening this month.',
      question: 'How do you spend them?',
      options: [
        { id: 'split', text: 'Read for ninety minutes, then practise one skill for thirty.', w: 100 },
        { id: 'skill', text: 'Practise your new skill for the full two hours every night.', w: 50 },
        { id: 'mood', text: 'Read on some days and follow your mood on the other days.', w: 40 },
        { id: 'search', text: 'Spend them online looking for the best skill to learn.', w: 10 },
      ],
      feedback: 'Books first, then one skill. Two hours a night is sixty hours in a month.',
    },
    {
      id: 'q9', chapter: 'Build', theme: 'pink', picture: 'people',
      scene: 'There are digital skills, hands-on skills and people skills.',
      question: 'Which of these is a people skill?',
      options: [
        { id: 'explain', text: 'Explaining your idea so that others understand it', w: 100 },
        { id: 'video', text: 'Editing a one-minute video on your phone', w: 0 },
        { id: 'repair', text: 'Repairing a cracked phone screen for a customer', w: 0 },
        { id: 'website', text: 'Building a small website for a shop on your street', w: 0 },
      ],
      feedback: 'People skills carry every other skill you have.',
    },
    {
      id: 'q10', chapter: 'Build', theme: 'pink', picture: 'app',
      scene: 'You want AI to build an app for a woman who sells food in Iwaya.',
      question: 'Which request will work best?',
      options: [
        { id: 'profit', text: '"An app for a food seller. It shows her daily profit in big numbers."', w: 100 },
        { id: 'colours', text: '"An app that calculates profit and has many colours and buttons."', w: 50 },
        { id: 'popular', text: '"An app for food, like the popular ones but better than them all."', w: 20 },
        { id: 'fine', text: '"A very fine and professional app that everybody will want to use."', w: 0 },
      ],
      feedback: 'Say who it is for, what it does and how it should look.',
    },
  ],
  promise: {
    id: 'q11', chapter: 'Your promise', theme: 'cream', picture: 'promise',
    scene: '',
    question: 'What will you do before next Saturday?',
    options: [
      { id: 'jamb', text: 'Register for JAMB', w: 0 },
      { id: 'timetable', text: 'Start a reading timetable', w: 0 },
      { id: 'skill', text: 'Pick one skill and begin', w: 0 },
      { id: 'help', text: 'Ask someone for help', w: 0 },
    ],
    feedback: 'Good. Tell one person in this room before you leave.',
  },
  // In tie-break order.
  strengths: [
    { name: 'The Starter', questions: ['q1', 'q3'], line: 'You move before everything is perfect.' },
    { name: 'The Comeback', questions: ['q6', 'q7', 'q8'], line: 'You plan, you fall, you get up and go again.' },
    { name: 'The Listener', questions: ['q2', 'q4', 'q5'], line: 'You pay attention, and it will pay you back.' },
    { name: 'The Builder', questions: ['q9', 'q10'], line: 'You can already picture what you want to make.' },
  ],
  encouragement: { below: 400, line: 'You stayed to the end. Now pick one thing and start this week.' },
};
