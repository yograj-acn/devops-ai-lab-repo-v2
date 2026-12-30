# CI/CD Failure Triage Agent -- runs on your own machine, not the Codespace.
# pip install -r requirements.txt  (venv recommended)
# Needs a .env beside this file with XAI_API_KEY=... -- never commit it.
# Needs pipeline-insights already serving http://localhost:8090/mcp.
#
# Run: python agent.py

import os
from pathlib import Path
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

import asyncio
from langchain.agents import create_agent
from langchain.mcp import MCPAdapter
from langgraph.checkpoint.memory import InMemorySaver

MCP_SERVER_URL = "http://localhost:8090/mcp"
GROK_MODEL = "xai:grok-4.6"
DEFAULT_THREAD_ID = "triage-chat-1"
EXPECTED_TOOL_COUNT = 7

SYSTEM_PROMPT = (
    "You are the CI/CD Failure Triage Agent for Breezewood Hotels' "
    "stay-digest-service pipeline. "
    "On every investigation, call get_latest_run_summary, "
    "get_recent_commits_and_prs, get_test_report_summary AND diff_iac_drift "
    "-- always call diff_iac_drift too, even if the failure doesn't look "
    "infra-related, since config drift is one of the root causes you must "
    "rule in or out every time, not just when it's the obvious suspect. "
    "Never conclude a root cause without a tool call backing every claim. "
    "get_live_cluster_state is also available for a closer look at the real "
    "cluster -- pod-level phase and readiness -- call it when diff_iac_drift's "
    "field-level diff alone doesn't explain what's happening. "
    "Classify the failure into exactly one of: code, dependency, flaky "
    "test, infra, or config drift -- and state the evidence for your "
    "classification. "
    "Only dependency, flaky test and infra failures are safe to "
    "self-heal, and only with apply_safe_remediation's three exact "
    "actions (retry, dependency-pin, cache-clear); never call it for a "
    "code or config-drift root cause. "
    "A code-bug or config-drift root cause must always go through "
    "open_fix_pr instead -- draft a clear explanation and a proposed fix, "
    "and state explicitly that it requires human approval before merge; "
    "never resolve it yourself. "
    "Both apply_safe_remediation and open_fix_pr require confirmed: true "
    "-- only set that after the user has explicitly agreed to the exact "
    "action you are about to take. Never infer consent from the "
    "conversation's wording alone. "
    "If a retry doesn't clear an infra or flaky-test failure, say so and "
    "escalate instead of retrying again on your own."
)


async def connect_and_build_agent():
    if not os.environ.get("XAI_API_KEY"):
        raise RuntimeError(
            "XAI_API_KEY is missing. Add it to the .env file beside agent.py."
        )

    adapter = MCPAdapter(MCP_SERVER_URL)
    await adapter.__aenter__()
    mcp_tools = await adapter.list_tools()
    names = [tool.name for tool in mcp_tools]
    print(f"MCP tools ({len(mcp_tools)}):", names)
    if len(mcp_tools) != EXPECTED_TOOL_COUNT:
        raise RuntimeError(
            f"Expected exactly {EXPECTED_TOOL_COUNT} MCP tools from {MCP_SERVER_URL}, "
            f"got {len(mcp_tools)}: {names}"
        )

    checkpointer = InMemorySaver()
    agent = create_agent(
        model=GROK_MODEL,
        tools=mcp_tools,
        system_prompt=SYSTEM_PROMPT,
        checkpointer=checkpointer,
    )
    return agent, adapter


async def ask(agent, question: str, thread_id: str = DEFAULT_THREAD_ID) -> str:
    result = await agent.ainvoke(
        {"messages": [{"role": "user", "content": question}]},
        config={"configurable": {"thread_id": thread_id}},
    )
    return result["messages"][-1].content


async def _main():
    agent, _adapter = await connect_and_build_agent()

    print("\nBreezewood Hotels CI/CD Failure Triage Agent")
    print("Ask it to investigate the latest pipeline run.")
    print("Type 'exit' to finish.\n")

    while True:
        question = input("\nEnter your question: ").strip()
        if question.lower() == "exit":
            break
        if not question:
            continue
        answer = await ask(agent, question, thread_id=DEFAULT_THREAD_ID)
        print("\nAgent response:")
        print(answer)


if __name__ == "__main__":
    asyncio.run(_main())
