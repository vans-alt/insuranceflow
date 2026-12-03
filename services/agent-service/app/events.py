"""RabbitMQ consumer for the agent-service (same topology as libs/common EventBus in the Node services):

  exchange insurance.events (topic) ─▶ queue agent-service.events ─(failure)─▶ insurance.dlx ─▶ agent-service.dlq

At-least-once delivery: handlers must be idempotent. A handler exception dead-letters the message
(never re-queued in a hot loop). The connection is robust: it reconnects after broker restarts.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Awaitable, Callable

log = logging.getLogger("agent.events")

EXCHANGE, DLX, SERVICE = "insurance.events", "insurance.dlx", "agent-service"


async def consume(url: str, patterns: list[str], handler: Callable[[dict], Awaitable[None]]) -> None:
    import aio_pika

    while True:
        try:
            connection = await aio_pika.connect_robust(url)
            async with connection:
                channel = await connection.channel()
                await channel.set_qos(prefetch_count=4)
                exchange = await channel.declare_exchange(EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True)
                dlx = await channel.declare_exchange(DLX, aio_pika.ExchangeType.DIRECT, durable=True)
                dlq = await channel.declare_queue(f"{SERVICE}.dlq", durable=True)
                await dlq.bind(dlx, routing_key=f"{SERVICE}.dlq")
                queue = await channel.declare_queue(f"{SERVICE}.events", durable=True, arguments={
                    "x-dead-letter-exchange": DLX, "x-dead-letter-routing-key": f"{SERVICE}.dlq",
                })
                for p in patterns:
                    await queue.bind(exchange, routing_key=p)
                log.info("subscribed queue=%s.events patterns=%s", SERVICE, patterns)
                async with queue.iterator() as it:
                    async for message in it:
                        try:
                            evt = json.loads(message.body)
                            await handler(evt)
                            await message.ack()
                        except Exception:
                            log.exception("event failed → DLQ")
                            await message.reject(requeue=False)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("rabbitmq unavailable (%s); retrying in 5s", exc)
            await asyncio.sleep(5)


class Publisher:
    """Publishes with the same envelope as libs/common EventBus: { id, type, source, occurredAt, correlationId, data }."""

    def __init__(self, url: str):
        self.url = url
        self._conn = None
        self._exchange = None
        self._lock = asyncio.Lock()

    async def _ensure(self):
        import aio_pika

        async with self._lock:
            if self._exchange is None or self._conn is None or self._conn.is_closed:
                self._conn = await aio_pika.connect_robust(self.url)
                ch = await self._conn.channel()
                self._exchange = await ch.declare_exchange(EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True)
        return self._exchange

    async def publish(self, type_: str, data: dict, correlation_id: str | None = None) -> dict:
        import aio_pika

        evt = {"id": str(uuid.uuid4()), "type": type_, "source": SERVICE, "occurredAt": datetime.now(timezone.utc).isoformat(),
               "correlationId": correlation_id or str(uuid.uuid4()), "data": data}
        exchange = await self._ensure()
        await exchange.publish(aio_pika.Message(json.dumps(evt, default=str).encode(), content_type="application/json",
                                                delivery_mode=aio_pika.DeliveryMode.PERSISTENT, message_id=evt["id"], type=type_),
                               routing_key=type_)
        log.info("event.published type=%s id=%s", type_, evt["id"])
        return evt

    async def close(self):
        if self._conn is not None:
            await self._conn.close()
