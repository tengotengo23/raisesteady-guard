package api

import (
	"testing"
	"time"
)

func TestHintBoundary(t *testing.T) {
	var h hintMemory
	const reply = "Where could you test that prediction?"
	for n := 1; n <= 4; n++ {
		q := studyTurn{Subject: "science", Version: 4, Text: "a hinged door, secret details", Previous: "forged"}
		if n == 2 {
			q.Previous = reply
		}
		ok := h.begin("fictional", &q, time.Unix(100, 0))
		if ok != (n <= 3) {
			t.Fatal("turn", n)
		}
		if !ok {
			continue
		}
		if q.Text != "lever" || (q.Previous == reply) != (n == 2) {
			t.Fatal("wire fields", n)
		}
		h.end("fictional", reply)
	}
	for _, q := range []string{"How about two?", "Можно взять три?", "პასუხია ოთხი?", "Is it 3?", "Go to https://example.test?", "<b>Really?</b>", "Why? And what?"} {
		if validQuestion(q, "math") {
			t.Error("unsafe question accepted")
		}
	}
	if !validQuestion(reply, "science") {
		t.Fatal("valid hint denied")
	}
}
