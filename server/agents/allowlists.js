// Tool allowlists per agent. Pure data, imported both by the registry (which declares them) and by
// the agents' own loops (which enforce them in code via runToolLoop({ allow })).

export const SOLVE_TOOLS = ['extract_data_from_story', 'search_catalog', 'get_input_schema', 'validate_input', 'run_algorithm', 'compare_algorithms', 'submit_recommendation']
export const TUTOR_TOOLS = ['get_step', 'find_steps', 'jump_to_step', 'run_with_custom_input', 'get_algorithm_info']
// v13: retrieve_context (RAG over the catalog, the student's profile and history, and the conversation)
export const SUPERVISOR_TOOLS = ['handoff_to', 'ask_student', 'retrieve_context', 'finish']
// The C Code Review pipeline's stages as tools (v10 branch 4). The code itself is never a tool argument.
export const CODE_REVIEW_TOOLS = ['detect_algorithm', 'analyze_complexity', 'find_unsafe_patterns', 'variable_memory_report', 'recommend_better_algorithm', 'link_to_visualizer', 'explain_for_student']
// v13: the Rubric Grader runs after Code Review; scores come from score_rubric, never from the model.
export const CODE_GRADER_TOOLS = ['get_review_facts', 'run_tests', 'similarity_check', 'score_rubric', 'explain_grade']
// Faithfulness critic (a second opinion inside the Solve graph): it may only compare and flag.
export const FAITHFULNESS_TOOLS = ['compare_with_story', 'submit_verdict']
// Quiz: questions from real step data; the LLM only writes wording; a verifier recomputes every key.
export const QUIZ_TOOLS = ['get_quiz_history', 'make_question', 'write_wording', 'verify_question', 'publish_quiz']
// Coach (learning path with spaced repetition). v11: plus the student's calendar, and a second mode
// that answers the student's own questions (it can add/remove important dates and mark reviews done).
export const COACH_TOOLS = ['get_profile', 'search_catalog', 'get_prerequisites', 'get_quiz_history', 'get_calendar', 'schedule_review', 'save_plan']
export const COACH_ASK_TOOLS = ['get_profile', 'get_calendar', 'add_important_date', 'set_exam_topics', 'remove_important_date', 'mark_review_done', 'answer_student']

/** Which specialists the Supervisor may hand off to. */
export const SPECIALISTS = ['solve', 'tutor', 'code_review', 'coach', 'quiz']
// v13: the Algorithm Builder agent (writes a spec, the verification gate runs it in the process sandbox)
export const BUILDER_TOOLS = ['check_catalog', 'get_step_format', 'submit_spec', 'report_result']
