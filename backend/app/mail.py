"""Sending an email, through whatever service speaks SMTP."""

from __future__ import annotations

import smtplib
import ssl
from collections.abc import Callable
from email.message import EmailMessage

from app.config import Settings

#: (to, subject, text)
Mailer = Callable[[str, str, str], None]


def smtp_mailer(settings: Settings) -> Mailer | None:
    """None when no mail service is configured."""
    if not settings.smtp_host or not settings.mail_from:
        return None

    def send(to: str, subject: str, text: str) -> None:
        message = EmailMessage()
        message["From"], message["To"], message["Subject"] = settings.mail_from, to, subject
        message.set_content(text)
        context = ssl.create_default_context()
        where = {"host": settings.smtp_host, "port": settings.smtp_port, "timeout": 20}
        # 465 is encrypted from the first byte; the rest ask for it. Never in the clear.
        if settings.smtp_port == 465:
            server = smtplib.SMTP_SSL(**where, context=context)
        else:
            server = smtplib.SMTP(**where)
        with server:
            if settings.smtp_port != 465:
                server.starttls(context=context)
            if settings.smtp_user:
                server.login(settings.smtp_user, settings.smtp_password)
            server.send_message(message)

    return send
