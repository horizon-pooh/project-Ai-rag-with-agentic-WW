import type {FastifyReply,FastifyRequest} from "fastify";

export function routeNotFound(request:FastifyRequest,reply:FastifyReply) {
  return reply.code(404).send({version:"1",request_id:request.id,status:"not_found",
    issues:[{path:"/",code:"route_not_found",message:"Route not found"}]});
}
