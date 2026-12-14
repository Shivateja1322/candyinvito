import { createServerFn } from "@tanstack/react-start";
import {
  approveAndDeployCore,
  deleteDeploymentCore,
  rejectDeploymentRequestCore,
  submitPublishRequestCore,
  submitRsvpCore,
} from "./publishing-core";

export const serverSubmitPublishRequest = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const data = (ctx.data || ctx) as any;
    return submitPublishRequestCore(data);
  });

export const serverApproveAndDeploy = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const data = (ctx.data || ctx) as any;
    return approveAndDeployCore(data);
  });

export const serverRejectDeploymentRequest = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const data = (ctx.data || ctx) as any;
    return rejectDeploymentRequestCore(data);
  });

export const serverDeleteDeployment = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const data = (ctx.data || ctx) as any;
    return deleteDeploymentCore(data);
  });

export const serverSubmitRsvp = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const data = (ctx.data || ctx) as any;
    return submitRsvpCore(data);
  });
