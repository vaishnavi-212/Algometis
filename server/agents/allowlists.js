// Tool allowlists per agent. Pure data, imported both by the registry (which declares them) and by
// the agents' own loops (which enforce them in code via runToolLoop({ allow })).

export const SOLVE_TOOLS = ['extract_data_from_story', 'search_catalog', 'get_input_schema', 'validate_input', 'run_algorithm', 'compare_algorithms', 'submit_recommendation']
export const TUTOR_TOOLS = ['get_step', 'find_steps', 'jump_to_step', 'run_with_custom_input', 'get_algorithm_info']
export const SUPERVISOR_TOOLS = ['handoff_to', 'ask_student', 'finish']
// The C Code Review pipeline is not an LLM tool loop yet (v10 branch 4 turns its stages into tools).
export const CODE_REVIEW_TOOLS = []

/** Which specialists the Supervisor may hand off to. */
export const SPECIALISTS = ['solve', 'tutor', 'code_review']
