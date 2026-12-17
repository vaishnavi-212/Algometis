// Intent and subject are separate. A new topic need not be in the algorithm registry.
export function learningRequest(text) {
  return /^(?:(?:please|hey|hi|can you|could you|can u|could u|i (?:want|need|would like) to|i wanna|help me)\s+)*(?:learn(?: about)?|understand|teach me|explain|walk me through|tell me about|introduce me to|how (?:does|do)|what (?:is|are))\s+\S/i.test(text.trim())
}

// Short local references for disconnected sessions. Live routing can name other methods.
const lessons = [
  [/\blogistic regression\b/i, 'Logistic regression', 'Logistic regression predicts the probability of a class, such as pass or fail. It converts a weighted score into a probability using the S-shaped sigmoid function. At a score of zero, that probability is 0.5.\n\nImagine predicting a pass from study time. Training adjusts the weight and bias by comparing predictions with actual results. Watch how the curve changes after each update.'],
  [/\b(?:simple )?linear regression\b/i, 'Linear regression', 'Linear regression fits a line to predict a number. It chooses the slope and intercept that minimize the sum of squared vertical errors.\n\nImagine one, two and three hours of practice giving scores of 3, 5 and 7. Each extra hour adds 2 in this example, so the line is y = 2x + 1. At four hours it predicts 9. A prediction is an estimate, not a guarantee.'],
  [/\bgradient descent\b/i, 'Gradient descent', 'Gradient descent adjusts a parameter in the direction that reduces a loss locally. For the loss x² at x = 3, the derivative is 6. With a learning rate of 0.1, the next x is 3 − 0.1 × 6 = 2.4. Try comparing the loss before and after the step.'],
  [/\bk[- ]?means\b/i, 'K-means clustering', 'K-means alternates between assigning points to the nearest center and moving each center to the mean of its group. With points 1, 3, 8 and 10 and centers 1 and 10, the new centers are 2 and 9.'],
  [/\b(?:sql|inner|left) joins?\b/i, null, 'A SQL join matches rows across tables using a condition. If you join students to grades on student ID, an inner join keeps matching pairs. A left join also keeps students without a grade and fills missing grade columns with NULL.'],
  [/\b(?:os )?deadlocks?\b/i, null, 'A deadlock happens when tasks are stuck waiting for resources that the other blocked tasks hold. Imagine one task holding a printer and waiting for a scanner while another holds the scanner and waits for the printer. Acquiring both in a consistent order prevents this cycle.'],
  [/\bphotosynthesis\b/i, null, 'Plants use light energy to make sugars from carbon dioxide and water. Oxygen is released when water is split. Think about a leaf in sunlight. The carbon in the sugar comes from the air.'],
]

export function localLesson(text) {
  const hit = lessons.find(([pattern]) => pattern.test(text))
  if (!hit || /\b(?:multiple|multivariate|non[- ]?|polynomial|logistic)\s*linear regression|\b(?:versus|vs|compare|difference between)\b/i.test(text)) return null
  return { method: hit[1], text: hit[2] }
}
