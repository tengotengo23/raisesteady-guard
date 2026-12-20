package news

import (
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

const sample = `<script type="application/ld+json">{"@type":"CollectionPage","hasPart":[
{"@type":"BlogPosting","headline":"A","url":"https://raisesteady.com/blogs/a","datePublished":"2026-12-01"},
{"@type":"BlogPosting","headline":"New","url":"https://raisesteady.com/blogs/b","datePublished":"2026-12-19"},
{"@type":"BlogPosting","headline":"Repeated","url":"https://raisesteady.com/blogs/b","datePublished":"2026-12-19"},
{"@type":"BlogPosting","headline":"Wait","url":"https://raisesteady.com/blogs/hidden","datePublished":"2027-01-01"},
{"@type":"BlogPosting","headline":"<script>","url":"https://raisesteady.com/blogs/no","datePublished":"2026-12-15"},
{"@type":"BlogPosting","headline":"Bad","url":"https://raisesteady.com/blogs/../admin","datePublished":"2026-12-14"},
{"@type":"BlogPosting","headline":"Wrong","url":"https://other.example/blogs/no","datePublished":"2026-12-14"}
]}</script>`

func TestPublicBlogIndex(t *testing.T) {
	posts, err := parsePosts([]byte(sample), "en", "2026-12-20")
	if err != nil || len(posts) != 2 || posts[0].TitleIn("en") != "New" {
		t.Fatalf("%v %v", posts, err)
	}
	ka, err := parsePosts([]byte(strings.ReplaceAll(sample, ".com/blogs/", ".com/ka/blogs/")), "ka", "2026-12-20")
	if err != nil || len(ka) != 2 || ka[0].ID != posts[0].ID {
		t.Fatalf("%v %v", ka, err)
	}
	if len(Visible(ka, "2026-12-20", []string{posts[0].ID})) != 1 {
		t.Fatal("hide did not survive language change")
	}
	for _, bad := range []string{sample + strings.Repeat("x", maxIndex), "<html></html>", strings.ReplaceAll(sample, ".com/", ".invalid/")} {
		if _, err := parsePosts([]byte(bad), "en", "2026-12-20"); err == nil {
			t.Fatal("accepted invalid index")
		}
	}
}

type blogTransport func(*http.Request) (*http.Response, error)

func (f blogTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestBlogCacheAndPrivacy(t *testing.T) {
	now := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	r := New("", func() time.Time { return now })
	n := 0
	r.client.Transport = blogTransport(func(req *http.Request) (*http.Response, error) {
		n++
		if req.URL.String() != "https://raisesteady.com/blogs" || req.Method != "GET" || req.Header.Get("Referer") != "" || req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" {
			t.Errorf("unexpected request %v", req.URL)
		}
		code := 200
		if n > 1 {
			code = 503
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(sample))}, nil
	})
	if len(r.Blog("en")) != 2 || len(r.Blog("en")) != 2 || n != 1 {
		t.Fatal("cold cache")
	}
	now = now.Add(TTL)
	if len(r.Blog("en")) != 2 || len(r.Blog("en")) != 2 || n != 2 {
		t.Fatal("fallback or retry delay")
	}
}
func TestPublishedBlogIndexOnline(t *testing.T) {
	if os.Getenv("KG_BLOG_ONLINE") != "1" {
		t.Skip("requires public RaiseSteady blog")
	}
	r := New("", time.Now)
	for _, lang := range Langs {
		items := r.Blog(lang)
		if len(items) == 0 {
			t.Errorf("no published posts for %s", lang)
			continue
		}
		t.Logf("%s, %d posts, latest %s %s", lang, len(items), items[0].Date, items[0].TitleIn(lang))
	}
}
