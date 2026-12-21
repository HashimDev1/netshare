import { useEffect, useState } from "react";
import axiosInstance from "../../../../api/axiosInstance";

const MAX_SIBLINGS = 8;
const NONE = [];

/**
 * GET /tasks/:id responses of the other finished tasks of the same execution group (other countries, or the
 * cloud half of a hybrid run). The group summary lists them, but without the measured values.
 *
 * groupSummary comes from TaskDetails; pass enabled = false when the page does not need them.
 */
export function useSiblingTasks(groupSummary, taskId, enabled = true) {
  const ids = enabled
    ? (groupSummary?.items || [])
      .filter((item) => item?.taskId && String(item.taskId) !== String(taskId) && ["completed", "settled"].includes(item.status))
      .slice(0, MAX_SIBLINGS)
      .map((item) => String(item.taskId))
      .join(",")
    : "";
  const [state, setState] = useState({ key: "", items: NONE });

  useEffect(() => {
    if (!ids) return undefined;
    let active = true;
    Promise.allSettled(ids.split(",").map((id) => axiosInstance.get(`/tasks/${encodeURIComponent(id)}`))).then((answers) => {
      if (active) setState({ key: ids, items: answers.filter((answer) => answer.status === "fulfilled").map((answer) => answer.value.data) });
    });
    return () => { active = false; };
  }, [ids]);

  return ids && state.key === ids ? state.items : NONE;
}
